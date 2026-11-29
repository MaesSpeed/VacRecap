import { recipeSchema } from "./recipe-schema.js";

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function fail(path, reason) {
  return { ok: false, path, reason };
}

function pass() {
  return { ok: true };
}

function typeOk(type, value) {
  switch (type) {
    case "null":
      return value === null;
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "array":
      return Array.isArray(value);
    case "object":
      return value !== null && typeof value === "object" && !Array.isArray(value);
    default:
      return false;
  }
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function validDateTime(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return false;
  if (!validDate(value.slice(0, 10))) return false;
  const hour = Number(value.slice(11, 13));
  const minute = Number(value.slice(14, 16));
  const second = Number(value.slice(17, 19));
  if (hour > 23 || minute > 59 || second > 60) return false;
  return Number.isFinite(Date.parse(value));
}

function formatOk(format, value) {
  if (format === "uuid") return UUID.test(value);
  if (format === "date") return validDate(value);
  if (format === "date-time") return validDateTime(value);
  return false;
}

function resolveRef(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return null;
  const parts = ref.slice(2).split("/");
  let node = root;
  for (const part of parts) {
    if (!node || typeof node !== "object") return null;
    node = node[part];
  }
  return node && typeof node === "object" ? node : null;
}

function validateNode(schema, value, path, root, depth) {
  if (!schema || typeof schema !== "object") return pass();
  if (depth > 40) return fail(path, "tiefe");
  if (schema.$ref) {
    const target = resolveRef(root, schema.$ref);
    if (!target) return fail(path, "ref");
    return validateNode(target, value, path, root, depth + 1);
  }
  if (Array.isArray(schema.oneOf)) {
    let hits = 0;
    for (const branch of schema.oneOf) {
      if (validateNode(branch, value, path, root, depth + 1).ok) hits += 1;
    }
    if (hits !== 1) return fail(path, "oneOf");
  }
  const types = schema.type == null ? null : [].concat(schema.type);
  if (value === null) {
    if (types && types.includes("null")) return pass();
    return fail(path, "null");
  }
  if (types && !types.some((type) => typeOk(type, value))) return fail(path, "type");
  if (Object.prototype.hasOwnProperty.call(schema, "const") && value !== schema.const) return fail(path, "const");
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return fail(path, "enum");

  const isObject = value !== null && typeof value === "object" && !Array.isArray(value);
  if (isObject && (schema.properties || schema.required || schema.additionalProperties === false)) {
    if (schema.additionalProperties === false) {
      const allowed = new Set(Object.keys(schema.properties || {}));
      for (const key of Object.keys(value)) {
        if (!allowed.has(key)) return fail(`${path}/${key}`, "additional");
      }
    }
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) return fail(`${path}/${key}`, "required");
    }
    for (const [key, sub] of Object.entries(schema.properties || {})) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const result = validateNode(sub, value[key], `${path}/${key}`, root, depth + 1);
      if (!result.ok) return result;
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems != null && value.length < schema.minItems) return fail(path, "minItems");
    if (schema.items) {
      for (let index = 0; index < value.length; index += 1) {
        const result = validateNode(schema.items, value[index], `${path}/${index}`, root, depth + 1);
        if (!result.ok) return result;
      }
    }
  }

  if (typeof value === "string") {
    if (schema.maxLength != null && value.length > schema.maxLength) return fail(path, "maxLength");
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return fail(path, "pattern");
    if (schema.format && !formatOk(schema.format, value)) return fail(path, "format");
  }

  if (typeof value === "number") {
    if (schema.minimum != null && value < schema.minimum) return fail(path, "minimum");
    if (schema.exclusiveMinimum != null && value <= schema.exclusiveMinimum) return fail(path, "exclusiveMinimum");
    if (schema.maximum != null && value > schema.maximum) return fail(path, "maximum");
  }

  return pass();
}

/** Prüfung gegen das Rezept-Schema (format_version 1). Kein Teil wird bei einem Verstoß behalten. */
export function validateRecipe(value) {
  const result = validateNode(recipeSchema, value, "", recipeSchema, 0);
  if (!result.ok) return { ok: false, path: result.path || "", reason: result.reason || "schema" };
  return { ok: true };
}
