import type { ModelStatRow } from "@t3tools/contracts/modelStats";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { finiteNumber, isModelStatRow, nonBlank, splitModelEffort } from "./modelEffort.ts";

/** Pages 200 models at a time with `?page=N`; the key goes in the `x-api-key` header. */
export const INTELLIGENCE_API_URL = "https://artificialanalysis.ai/api/v2/language/models/free";

export class IntelligenceApiParseError extends Schema.TaggedError<IntelligenceApiParseError>()(
  "IntelligenceApiParseError",
  { page: Schema.Number },
) {
  override get message(): string {
    return `Page ${this.page} of the Artificial Analysis models API was not in the expected shape.`;
  }
}

const OptionalText = Schema.optional(Schema.NullOr(Schema.String));
const OptionalNumber = Schema.optional(Schema.NullOr(Schema.Number));

const ApiModel = Schema.Struct({
  name: Schema.String,
  slug: OptionalText,
  model_creator: Schema.optional(Schema.NullOr(Schema.Struct({ name: OptionalText }))),
  evaluations: Schema.optional(
    Schema.NullOr(Schema.Struct({ artificial_analysis_intelligence_index: OptionalNumber })),
  ),
  artificial_analysis_intelligence_index_cost: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        cost_per_task: Schema.optional(
          Schema.NullOr(Schema.Struct({ total_cost: OptionalNumber })),
        ),
      }),
    ),
  ),
});
type ApiModel = typeof ApiModel.Type;

const ApiPage = Schema.Struct({
  pagination: Schema.optional(
    Schema.NullOr(Schema.Struct({ has_more: Schema.optional(Schema.NullOr(Schema.Boolean)) })),
  ),
  data: Schema.Array(Schema.Unknown),
});

const decodeApiPage = Schema.decodeUnknownOption(ApiPage);
const decodeApiModel = Schema.decodeUnknownOption(ApiModel);

function toModelStatRow(model: ApiModel): ModelStatRow | undefined {
  const score = finiteNumber(model.evaluations?.artificial_analysis_intelligence_index);
  if (score === undefined) return undefined;
  const named = splitModelEffort(model.name);
  const slug = nonBlank(model.slug);
  const suffix = named.effort === undefined ? undefined : `-${named.effort}`;
  const modelSlug =
    slug !== undefined && suffix !== undefined && slug.endsWith(suffix)
      ? slug.slice(0, -suffix.length)
      : slug;
  const creator = nonBlank(model.model_creator?.name);
  const costPerTaskUsd = finiteNumber(
    model.artificial_analysis_intelligence_index_cost?.cost_per_task?.total_cost,
  );
  const candidate: ModelStatRow = {
    model: named.model,
    ...(modelSlug ? { modelSlug } : {}),
    ...(creator === undefined ? {} : { creator }),
    ...(named.effort === undefined ? {} : { effort: named.effort }),
    score,
    ...(costPerTaskUsd === undefined ? {} : { costPerTaskUsd }),
  };
  return isModelStatRow(candidate) ? candidate : undefined;
}

/** One page of the models API: its scored rows, and whether another page follows. */
export function parseIntelligencePage(
  body: unknown,
  page: number,
): Result.Result<
  { readonly rows: ReadonlyArray<ModelStatRow>; readonly hasMore: boolean },
  IntelligenceApiParseError
> {
  const decoded = decodeApiPage(body);
  if (Option.isNone(decoded)) return Result.fail(new IntelligenceApiParseError({ page }));
  const rows = decoded.value.data.flatMap((item) =>
    Option.match(decodeApiModel(item), {
      onNone: () => [],
      onSome: (model) => toModelStatRow(model) ?? [],
    }),
  );
  return Result.succeed({ rows, hasMore: decoded.value.pagination?.has_more === true });
}
