import type { ZodType } from "zod";

interface ZodDef {
  typeName?: string;
  /** Object fields */
  shape?: () => Record<string, ZodType>;
  /** Array items, or the type behind a brand */
  type?: ZodType;
  /** Enum values: a list, or a TypeScript enum */
  values?: string[] | Record<string, string | number>;
  /** Literal value */
  value?: unknown;
  /** Wrapped type of optional, nullable, default, catch and readonly */
  innerType?: ZodType;
  /** Wrapped type of transform, refine and preprocess */
  schema?: ZodType;
  /** First type of a pipe */
  in?: ZodType;
}

const defOf = (schema: ZodType): ZodDef => (schema._def as ZodDef | undefined) ?? {};

/** The type a wrapper adds something to, or undefined for a plain type. */
function unwrap(def: ZodDef): ZodType | undefined {
  return (
    def.innerType ?? def.schema ?? def.in ?? (def.typeName === "ZodBranded" ? def.type : undefined)
  );
}

/** The text that tells a model which JSON to return. */
export function jsonInstruction(schema: ZodType): string {
  return `\n\nRespond with ONLY a JSON object matching this schema, no other text:\n${JSON.stringify(zodToJsonSchema(schema), null, 2)}`;
}

/**
 * Minimal Zod → JSON Schema conversion for output schema instructions.
 * Only handles the common cases needed for prompt engineering.
 */
function zodToJsonSchema(schema: ZodType): Record<string, unknown> {
  const def = defOf(schema);

  switch (def.typeName) {
    case "ZodObject": {
      const shape = def.shape?.() ?? {};
      return {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(shape).map(([key, value]) => [key, zodToJsonSchema(value)]),
        ),
        required: Object.keys(shape).filter((key) => !mayBeMissing(shape[key])),
      };
    }
    case "ZodArray":
      return { type: "array", items: def.type ? zodToJsonSchema(def.type) : {} };
    case "ZodNullable":
      return { anyOf: [def.innerType ? zodToJsonSchema(def.innerType) : {}, { type: "null" }] };
    case "ZodEnum":
      return { type: "string", enum: def.values };
    case "ZodNativeEnum": {
      // A numeric TypeScript enum also maps each number back to its name. Zod skips those names too.
      const values = (def.values ?? {}) as Record<string, string | number>;
      return { enum: Object.values(values).filter((value) => typeof values[value] !== "number") };
    }
    case "ZodLiteral":
      return { const: def.value };
    case "ZodString":
    case "ZodDate":
      return { type: "string" };
    case "ZodNumber":
      return { type: "number" };
    case "ZodBoolean":
      return { type: "boolean" };
  }
  // Describe what the model writes, before any transform. {} is any JSON value.
  const inner = unwrap(def);
  return inner ? zodToJsonSchema(inner) : {};
}

/** Read this from the types: Zod's isOptional() runs the caller's own transforms. */
function mayBeMissing(schema: ZodType): boolean {
  const def = defOf(schema);
  if (["ZodOptional", "ZodDefault", "ZodCatch"].includes(def.typeName ?? "")) return true;
  const inner = unwrap(def);
  return inner ? mayBeMissing(inner) : false;
}

/**
 * Parse the first JSON object in a reply, or return undefined.
 * The result is not validated: the pipeline checks every output boundary.
 */
export function parseJsonObject(text: string): unknown {
  const allJson = isJson(text);
  let start = -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (depth === 0) {
      if (ch !== "{") continue;
      start = i;
      depth = 1;
    } else if (escaped) escaped = false;
    else if (ch === "\\" && inString) escaped = true;
    else if (ch === '"') inString = !inString;
    else if (inString) continue;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1));
      } catch {
        // Braces inside a string of a reply that is all JSON: the pipeline reads it whole.
        if (allJson) return undefined;
        // Braces in the model's reasoning: try the next object.
      }
    }
  }
  return undefined;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
