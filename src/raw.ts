import { SqlBuildError } from "./errors";
import { CallbackExpression, SqlText, valueToNode } from "./expression";
import type { SqlExpression as Expression, SqlNode } from "./expression";

class RawExpression<T> extends CallbackExpression<T> {
  constructor(parts: readonly SqlNode[]) {
    super((ctx) => parts.map((part) => part.render(ctx)).join(""));
  }
}

/**
 * Tagged-template escape hatch. Expressions and subqueries interpolate as SQL
 * (subqueries parenthesized, aliases stripped); plain values are bound as
 * parameters.
 *
 * ```ts
 * sql`lower(${users.name}) = ${"jeff"}`
 * ```
 */
export function sql<T = unknown>(
  strings: TemplateStringsArray,
  ...values: unknown[]
): Expression<T> {
  const parts: SqlNode[] = [];

  strings.forEach((text, index) => {
    if (text) {
      parts.push(new SqlText(text));
    }
    if (index < values.length) {
      parts.push(valueToNode(values[index]));
    }
  });

  return new RawExpression<T>(parts);
}

/**
 * Positional escape hatch using `?` placeholders. Expressions and subqueries
 * interpolate as SQL (subqueries parenthesized, aliases stripped); plain
 * values are bound as parameters.
 *
 * ```ts
 * raw("lower(name) = ?", "jeff")
 * ```
 */
export function raw<T = unknown>(text: string, ...values: unknown[]): Expression<T> {
  const placeholders = text.split("?").length - 1;
  if (placeholders !== values.length) {
    throw new SqlBuildError(
      `raw() received ${values.length} value(s) for ${placeholders} placeholder(s)`,
    );
  }

  const parts: SqlNode[] = [];
  let start = 0;
  let valueIndex = 0;

  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "?" && valueIndex < values.length) {
      parts.push(new SqlText(text.slice(start, index)));
      parts.push(valueToNode(values[valueIndex]));
      valueIndex += 1;
      start = index + 1;
    }
  }

  parts.push(new SqlText(text.slice(start)));
  return new RawExpression<T>(parts);
}
