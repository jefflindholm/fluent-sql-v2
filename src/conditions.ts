import { SqlBuildError } from "./errors";
import { SqlCondition } from "./expression";
import type { SqlNode } from "./expression";

export {
  betweenComparison as between,
  comparison,
  inComparison as inList,
  isNullComparison as isNull,
  SqlCondition,
} from "./expression";

export function and(...conditions: SqlCondition[]): SqlCondition {
  return group("and", conditions);
}

export function or(...conditions: SqlCondition[]): SqlCondition {
  return group("or", conditions);
}

export function not(condition: SqlCondition): SqlCondition {
  return new SqlCondition((ctx) => `not (${condition.render(ctx)})`);
}

export function exists(query: SqlNode): SqlCondition {
  return new SqlCondition((ctx) => `exists (${query.render(ctx)})`);
}

export function notExists(query: SqlNode): SqlCondition {
  return new SqlCondition((ctx) => `not exists (${query.render(ctx)})`);
}

function group(operator: "and" | "or", conditions: SqlCondition[]): SqlCondition {
  if (conditions.length === 0) {
    throw new SqlBuildError(`${operator}() requires at least one condition`);
  }
  return new SqlCondition(
    (ctx) => `(${conditions.map((condition) => condition.render(ctx)).join(` ${operator} `)})`,
  );
}
