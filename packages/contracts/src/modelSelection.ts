import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderOptionSelections } from "./model.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});

const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.NullOr(Schema.String)).annotateKey({ advertiseNull: true }),
  instanceId: Schema.optional(Schema.NullOr(Schema.String)).annotateKey({ advertiseNull: true }),
  model: Schema.String,
  // Keep decoding array or object forms; advertised MCP JSON Schema uses the object map.
  options: Schema.optional(Schema.NullOr(ProviderOptionSelections)),
});

const followLatest = { followLatest: Schema.optionalKey(Schema.Boolean) };
const DefaultModelSelectionSource = Schema.Struct({
  ...ModelSelectionSource.fields,
  ...followLatest,
});
const DefaultModelSelectionWire = Schema.Struct({ ...ModelSelectionWire.fields, ...followLatest });

const normalizeInstance = SchemaTransformation.transform<
  typeof DefaultModelSelectionWire.Encoded,
  typeof DefaultModelSelectionSource.Type
>({
  decode: ({ provider, instanceId, options, ...fields }) =>
    ({
      ...fields,
      ...(options === undefined || options === null ? {} : { options }),
      instanceId: instanceId ?? provider ?? undefined,
    }) as typeof DefaultModelSelectionWire.Encoded,
  encode: (selection) => selection as typeof DefaultModelSelectionSource.Type,
});

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(ModelSelectionWire, normalizeInstance),
);
export type ModelSelection = typeof ModelSelection.Type;

export const DefaultModelSelection = DefaultModelSelectionSource.pipe(
  Schema.decodeTo(DefaultModelSelectionWire, normalizeInstance),
);
export type DefaultModelSelection = typeof DefaultModelSelection.Type;
