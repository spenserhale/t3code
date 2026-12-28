import type { ModelStatRow } from "@t3tools/contracts/modelStats";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { finiteNumber, isModelStatRow, nonBlank, splitModelEffort } from "./modelEffort.ts";

export const CODING_AGENTS_PAGE_URL = "https://artificialanalysis.ai/agents/coding-agents";

export class CodingAgentsPageParseError extends Schema.TaggedError<CodingAgentsPageParseError>()(
  "CodingAgentsPageParseError",
  { flightChunks: Schema.Number, candidates: Schema.Number },
) {
  override get message(): string {
    return `The coding agents page held no readable rows (${this.flightChunks} flight chunks, ${this.candidates} candidates).`;
  }
}

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));
const OptionalNumber = Schema.optional(Schema.NullOr(Schema.Number));

const PageRow = Schema.Struct({
  id: Schema.String,
  isDefault: Schema.optional(Schema.NullOr(Schema.Boolean)),
  agentName: OptionalText,
  display: Schema.optional(
    Schema.NullOr(Schema.Struct({ agent: OptionalText, model: OptionalText })),
  ),
  model: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        release: Schema.optional(Schema.NullOr(Schema.Struct({ shortName: OptionalText }))),
        name: OptionalText,
        effort: Schema.optional(Schema.NullOr(Schema.Struct({ slug: OptionalText }))),
      }),
    ),
  ),
  agentRelease: Schema.optional(Schema.NullOr(Schema.Struct({ key: OptionalText }))),
  modelCreators: Schema.optional(
    Schema.NullOr(Schema.Array(Schema.Struct({ name: OptionalText }))),
  ),
  indexScore: OptionalNumber,
  mean: Schema.optional(Schema.NullOr(Schema.Struct({ costUsd: OptionalNumber }))),
});
type PageRow = typeof PageRow.Type;

const decodeFlightString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));
const decodePageRow = Schema.decodeUnknownOption(Schema.fromJsonString(PageRow));

// Next.js streams the page's data as JSON string literals pushed onto `self.__next_f`.
const FLIGHT_PUSH = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
const ROW_START = /\{"id":"[0-9a-f]{32}","isDefault"/g;
const SLUG = /^[a-z0-9][a-z0-9.-]*$/;

/** End of the JSON object opening at `start`, or -1 when the text stops first. */
function objectEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (char === "\\") index += 1;
      else if (char === '"') inString = false;
    } else if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
  }
  return -1;
}

/** "Codex:gpt-6-2-sol" names the model the harness ran. */
function slugFromReleaseKey(key: string | null | undefined): string | undefined {
  const slug = key?.slice(key.indexOf(":") + 1).trim();
  return key?.includes(":") && slug !== undefined && SLUG.test(slug) ? slug : undefined;
}

function toModelStatRow(row: PageRow): ModelStatRow | undefined {
  const score = finiteNumber(row.indexScore);
  if (score === undefined) return undefined;
  const named = splitModelEffort(row.model?.name ?? row.display?.model ?? "");
  const model = nonBlank(row.model?.release?.shortName) ?? named.model;
  const effort = row.model ? nonBlank(row.model.effort?.slug)?.toLowerCase() : named.effort;
  const agent = nonBlank(row.display?.agent) ?? nonBlank(row.agentName);
  const modelSlug = slugFromReleaseKey(row.agentRelease?.key);
  const creators = (row.modelCreators ?? []).flatMap((creator) => nonBlank(creator.name) ?? []);
  const costPerTaskUsd = finiteNumber(row.mean?.costUsd);
  const candidate: ModelStatRow = {
    ...(agent === undefined ? {} : { agent }),
    model,
    ...(modelSlug === undefined ? {} : { modelSlug }),
    ...(creators.length === 0 ? {} : { creator: creators.join(" + ") }),
    ...(effort === undefined ? {} : { effort }),
    score: score * 100,
    ...(costPerTaskUsd === undefined ? {} : { costPerTaskUsd }),
    ...(row.isDefault === true ? { isDefault: true } : {}),
  };
  return isModelStatRow(candidate) ? candidate : undefined;
}

/**
 * Rows of `https://artificialanalysis.ai/agents/coding-agents`, read from the page's HTML. A page
 * with no readable row is a failure, so a redesign never reads as an empty leaderboard.
 */
export function parseCodingAgentsPage(
  html: string,
): Result.Result<ReadonlyArray<ModelStatRow>, CodingAgentsPageParseError> {
  const chunks = [...html.matchAll(FLIGHT_PUSH)].flatMap((match) =>
    Option.toArray(decodeFlightString(match[1])),
  );
  const flight = chunks.join("");
  const seen = new Set<string>();
  const rows: Array<ModelStatRow> = [];
  let candidates = 0;
  for (const match of flight.matchAll(ROW_START)) {
    candidates += 1;
    const end = objectEnd(flight, match.index);
    if (end < 0) continue;
    const decoded = decodePageRow(flight.slice(match.index, end));
    if (Option.isNone(decoded) || seen.has(decoded.value.id)) continue;
    seen.add(decoded.value.id);
    const row = toModelStatRow(decoded.value);
    if (row) rows.push(row);
  }
  return rows.length === 0
    ? Result.fail(new CodingAgentsPageParseError({ flightChunks: chunks.length, candidates }))
    : Result.succeed(rows);
}
