/**
 * The per-property AI analysis: one request carrying the listing fact sheet
 * and its photos, answered with a schema-constrained JSON analysis.
 *
 * Server-only.
 */
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import {
  addUsage,
  assertCompleted,
  type BetaContentBlockParam,
  defaultRunner,
  emptyUsage,
  type MessageRunner,
  messageText,
  runWithFallbacks,
  toAnalysisUsage,
  toApiError,
} from "../ai/client";
import { ApiError } from "../api/server";
import { type Effort, getConfig } from "../config";
import type { AnalysisInput } from "../modules";
import type { PropertyAnalysis } from "../types";
import { type PreparedPhoto, preparePhotos } from "./photos";
import { ANALYSIS_PROMPT_VERSION, ANALYSIS_REQUEST, ANALYSIS_SYSTEM, buildFactSheet } from "./prompt";
import { InvalidAnalysisError, modelAnalysisSchema, normalizeAnalysis } from "./schema";

/** Room for the model's reasoning plus the analysis itself. */
const MAX_OUTPUT_TOKENS = 32_000;
/** Longest the model call may run when the caller sets no deadline. */
const MODEL_TIMEOUT_MS = 225_000;
/** A model call that cannot get at least this long is not started (and not paid for). */
const MIN_MODEL_MS = 75_000;
/** Time kept back after the model call for saving and answering. */
const AFTER_MODEL_MS = 5_000;
const TIMEOUT_HINT = "If this keeps happening, lower ANALYSIS_EFFORT or MAX_PHOTOS_PER_LISTING.";

export interface AnalyzeDeps {
  run?: MessageRunner;
  /** Replaces the photo downloader in tests. */
  loadPhotos?: typeof preparePhotos;
  now?: () => Date;
  model?: string;
  effort?: Effort;
  /** Epoch milliseconds by which the whole analysis must be done (the request's own time limit). */
  deadlineAt?: number;
  /** Runs right before the model request is sent; throwing here cancels the request (the spend guard). */
  beforeModelCall?: () => Promise<void>;
}

/** The user turn: fact sheet, then each photo preceded by its number, then the ask. */
export function buildUserContent(factSheet: string, photos: readonly PreparedPhoto[]): BetaContentBlockParam[] {
  const content: BetaContentBlockParam[] = [{ type: "text", text: factSheet }];
  photos.forEach((photo, index) => {
    content.push({ type: "text", text: `Photo ${index + 1}:` });
    content.push({ type: "image", source: { type: "base64", media_type: photo.mediaType, data: photo.data } });
  });
  content.push({ type: "text", text: ANALYSIS_REQUEST });
  return content;
}

export async function analyzeWithClaude(input: AnalysisInput, deps: AnalyzeDeps = {}): Promise<PropertyAnalysis> {
  const config = getConfig();
  const run = deps.run ?? defaultRunner;
  const model = deps.model ?? config.analysisModel;
  const effort = deps.effort ?? config.analysisEffort;
  const now = deps.now ? deps.now() : new Date();
  const { listing } = input.item;
  const what = "analyze this listing";

  try {
    // Photos may use what the deadline leaves after the shortest useful model call.
    const photoTimeoutMs =
      deps.deadlineAt === undefined ? undefined : deps.deadlineAt - Date.now() - MIN_MODEL_MS - AFTER_MODEL_MS;
    // Some sources' download links are short-lived and come separately from the addresses a page shows.
    const sources = listing.photoSources && listing.photoSources.length === listing.photos.length ? listing.photoSources : null;
    const shownAs = (downloaded: string): string => {
      const index = sources ? sources.indexOf(downloaded) : -1;
      return index >= 0 ? listing.photos[index] : downloaded;
    };
    const batch = await (deps.loadPhotos ?? preparePhotos)(sources ?? listing.photos, {
      listingId: listing.id,
      ...(listing.photoLabels && listing.photoLabels.length > 0 ? { labels: listing.photoLabels } : {}),
      ...(photoTimeoutMs === undefined ? {} : { timeoutMs: photoTimeoutMs }),
    });
    // Photos are half of what is being paid for. When the listing has some and
    // every download failed, the fault is on the way to the image server, and
    // a paid analysis of the text alone would be kept for a year.
    if (batch.attempted > 0 && batch.photos.length === 0) {
      throw new ApiError(
        "upstream_error",
        `None of this listing's photos could be downloaded (${batch.attempted} tried), so the analysis was not started and nothing was charged. ` +
          "Try again in a minute. To analyze listings from their text alone, set MAX_PHOTOS_PER_LISTING=0.",
      );
    }
    const largestEdgePx =
      batch.photos.length > 0 ? Math.max(...batch.photos.map((photo) => Math.max(photo.width, photo.height))) : null;
    const factSheet = buildFactSheet(
      input,
      {
        sent: batch.photos.length,
        total: Math.max(listing.photoCount, listing.photos.length),
        tried: batch.attempted,
        failed: batch.failed,
        spread: (batch.available ?? batch.attempted) > batch.attempted,
        largestEdgePx,
      },
      now.toISOString().slice(0, 10),
    );

    // Give the model everything the deadline leaves, and do not start a call that cannot finish.
    const modelTimeoutMs =
      deps.deadlineAt === undefined ? MODEL_TIMEOUT_MS : deps.deadlineAt - Date.now() - AFTER_MODEL_MS;
    if (modelTimeoutMs < MIN_MODEL_MS) {
      throw new ApiError(
        "upstream_error",
        "Loading the listing and its photos took too long, so the analysis was not started. Try again.",
      );
    }

    await deps.beforeModelCall?.();
    const message = await runWithFallbacks(
      run,
      {
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        output_config: {
          effort,
          format: { type: "json_schema", schema: betaZodOutputFormat(modelAnalysisSchema).schema },
        },
        system: ANALYSIS_SYSTEM,
        messages: [{ role: "user", content: buildUserContent(factSheet, batch.photos) }],
      },
      { timeoutMs: modelTimeoutMs },
    );
    assertCompleted(message, what);

    let raw: unknown;
    try {
      raw = JSON.parse(messageText(message));
    } catch {
      throw new ApiError("ai_error", "The AI model returned an unreadable analysis. Try again.");
    }
    const parsed = modelAnalysisSchema.safeParse(raw);
    if (!parsed.success) {
      throw new ApiError("ai_error", "The AI model returned an incomplete analysis. Try again.");
    }

    let result;
    try {
      result = normalizeAnalysis(parsed.data, batch.photos.length);
    } catch (error) {
      if (error instanceof InvalidAnalysisError) {
        throw new ApiError("ai_error", `The AI model returned an unusable analysis (${error.message}). Try again.`);
      }
      throw error;
    }

    // `message.model` differs from the requested model when a refusal fallback served the request.
    const servedBy = message.model || model;
    // Kept for a year: the lasting addresses, never the download links.
    let kept = listing;
    if (listing.photoSources) {
      const { photoSources: _shortLived, ...rest } = listing;
      void _shortLived;
      kept = rest;
    }
    return {
      listingId: listing.id,
      fingerprint: input.item.fingerprint,
      listing: kept,
      result,
      photoUrls: batch.photos.map((photo) => shownAs(photo.url)),
      photosFailed: batch.failed,
      photoLargestEdgePx: largestEdgePx,
      model: servedBy,
      effort,
      promptVersion: ANALYSIS_PROMPT_VERSION,
      usage: toAnalysisUsage(servedBy, addUsage(emptyUsage(), message)),
      analyzedAt: now.toISOString(),
      method: "claude",
    };
  } catch (error) {
    throw toApiError(error, what, TIMEOUT_HINT);
  }
}
