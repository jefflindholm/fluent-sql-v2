import { SqlBuildError } from "./errors";
import { BoundValue, CallbackExpression, SqlText, isSqlNode, renderValue } from "./expression";
import type { RenderContext, SqlExpression, SqlNode } from "./expression";

class FunctionExpression<T> extends CallbackExpression<T> {
  constructor(name: string, args: readonly SqlNode[]) {
    super((ctx) => `${name}(${args.map((arg) => arg.render(ctx)).join(", ")})`);
  }
}

function arg(value: unknown): SqlNode {
  return isSqlNode(value) ? value : new BoundValue(value);
}

export function count(expression?: SqlNode): SqlExpression<number> {
  return new FunctionExpression<number>("count", [expression ?? new SqlText("*")]);
}

export function countDistinct(expression: SqlNode): SqlExpression<number> {
  return new CallbackExpression<number>((ctx) => `count(distinct ${expression.render(ctx)})`);
}

export function min<T>(expression: SqlExpression<T>): SqlExpression<T> {
  return new FunctionExpression<T>("min", [expression]);
}

export function max<T>(expression: SqlExpression<T>): SqlExpression<T> {
  return new FunctionExpression<T>("max", [expression]);
}

export function sum(expression: SqlExpression<number>): SqlExpression<number> {
  return new FunctionExpression<number>("sum", [expression]);
}

export function avg(expression: SqlExpression<number>): SqlExpression<number> {
  return new FunctionExpression<number>("avg", [expression]);
}

export function coalesce<T>(...expressions: SqlExpression<T>[]): SqlExpression<T> {
  return new FunctionExpression<T>("coalesce", expressions);
}

export function cast<T>(expression: SqlNode, type: string): SqlExpression<T> {
  return new CallbackExpression<T>((ctx) => `cast(${expression.render(ctx)} as ${type})`);
}

export function lower(expression: SqlNode): SqlExpression<string> {
  return new FunctionExpression<string>("lower", [expression]);
}

export function upper(expression: SqlNode): SqlExpression<string> {
  return new FunctionExpression<string>("upper", [expression]);
}

export function trim(expression: SqlNode): SqlExpression<string> {
  return new FunctionExpression<string>("trim", [expression]);
}

export function ltrim(expression: SqlNode): SqlExpression<string> {
  return new FunctionExpression<string>("ltrim", [expression]);
}

export function rtrim(expression: SqlNode): SqlExpression<string> {
  return new FunctionExpression<string>("rtrim", [expression]);
}

export function length(expression: SqlNode): SqlExpression<number> {
  return new FunctionExpression<number>("length", [expression]);
}

export function concat(...values: unknown[]): SqlExpression<string> {
  return new FunctionExpression<string>(
    "concat",
    values.map((value) => arg(value)),
  );
}

export function substring(
  expression: SqlNode,
  start: unknown,
  count?: unknown,
): SqlExpression<string> {
  const args = [expression, arg(start)];
  if (count !== undefined) {
    args.push(arg(count));
  }
  return new FunctionExpression<string>("substring", args);
}

export function replace(
  expression: SqlNode,
  search: unknown,
  replacement: unknown,
): SqlExpression<string> {
  return new FunctionExpression<string>("replace", [expression, arg(search), arg(replacement)]);
}

export function now(): SqlExpression<Date> {
  return new CallbackExpression<Date>(() => "now()");
}

export function currentDate(): SqlExpression<string> {
  return new CallbackExpression<string>(() => "current_date");
}

export function currentTimestamp(): SqlExpression<Date> {
  return new CallbackExpression<Date>(() => "current_timestamp");
}

export function dateTrunc(part: string, expression: SqlNode): SqlExpression<Date> {
  return new CallbackExpression<Date>(
    (ctx) => `date_trunc(${ctx.bind(part)}, ${expression.render(ctx)})`,
  );
}

export function extract(part: string, expression: SqlNode): SqlExpression<number> {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) {
    throw new SqlBuildError("invalid date part");
  }
  return new CallbackExpression<number>((ctx) => `extract(${part} from ${expression.render(ctx)})`);
}

export function nullif<T>(left: SqlNode, right: unknown): SqlExpression<T> {
  return new CallbackExpression<T>(
    (ctx) => `nullif(${left.render(ctx)}, ${renderValue(ctx, right)})`,
  );
}

export function greatest<T>(...values: unknown[]): SqlExpression<T> {
  return new FunctionExpression<T>(
    "greatest",
    values.map((value) => arg(value)),
  );
}

export function least<T>(...values: unknown[]): SqlExpression<T> {
  return new FunctionExpression<T>(
    "least",
    values.map((value) => arg(value)),
  );
}

function renderSet(ctx: RenderContext, value: readonly unknown[] | SqlNode): string {
  if (isSqlNode(value)) {
    return value.render(ctx);
  }
  return `array[${value.map((item) => renderValue(ctx, item)).join(", ")}]`;
}

export function any<T = unknown>(value: readonly unknown[] | SqlNode): SqlExpression<T> {
  return new CallbackExpression<T>((ctx) => `any (${renderSet(ctx, value)})`);
}

export function all<T = unknown>(value: readonly unknown[] | SqlNode): SqlExpression<T> {
  return new CallbackExpression<T>((ctx) => `all (${renderSet(ctx, value)})`);
}
