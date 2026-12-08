import { CallbackExpression, SqlText } from "./expression";
import type { SqlExpression, SqlNode } from "./expression";

class FunctionExpression<T> extends CallbackExpression<T> {
  constructor(name: string, args: readonly SqlNode[]) {
    super((ctx) => `${name}(${args.map((arg) => arg.render(ctx)).join(", ")})`);
  }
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
