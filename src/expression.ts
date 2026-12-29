import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";

/** Collects bound parameters while rendering a statement. */
export class RenderContext {
  readonly params: Record<string, unknown> = {};
  readonly dialect: Dialect;
  private readonly names = new Set<string>();
  private anonymous = 0;

  constructor(dialect: Dialect) {
    this.dialect = dialect;
  }

  /** Binds a value under `name`, or an anonymous `pN` name when none is given. */
  bind(value: unknown, name?: string): string {
    const parameter = name ? this.uniqueName(sanitizeName(name)) : this.anonymousName();
    this.params[parameter] = value;
    return this.dialect.placeholder(parameter);
  }

  quote(identifier: string): string {
    return this.dialect.quoteIdentifier(identifier);
  }

  private uniqueName(base: string): string {
    let candidate = base;
    let suffix = 1;
    while (this.names.has(candidate)) {
      suffix += 1;
      candidate = `${base}_${suffix}`;
    }
    this.names.add(candidate);
    return candidate;
  }

  private anonymousName(): string {
    let candidate: string;
    do {
      this.anonymous += 1;
      candidate = `p${this.anonymous}`;
    } while (this.names.has(candidate));
    this.names.add(candidate);
    return candidate;
  }
}

function sanitizeName(name: string): string {
  const sanitized = name.replace(/[^A-Za-z0-9_]/g, "_");
  return /^[A-Za-z_]/.test(sanitized) ? sanitized : `p_${sanitized}`;
}

/** Anything that can render itself to SQL. */
export interface SqlNode {
  render(ctx: RenderContext): string;
}

/** A table-like source usable in `FROM` and joins. */
export interface TableSource {
  /** Unquoted table name or alias, used for parameter naming. */
  referenceName(): string;
  /** How the source is referenced in expressions (alias if present, otherwise name). */
  qualifiedName(ctx: RenderContext): string;
  /** How the source appears in `FROM`/`JOIN`, including `AS alias`. */
  renderSource(ctx: RenderContext): string;
}

/**
 * Base class for typed expressions. `T` is the value type, `Alias` is the
 * output key once `.as(...)` has been applied (used for row inference).
 */
export abstract class SqlExpression<T = unknown, Alias extends string | undefined = undefined>
  implements SqlNode
{
  declare readonly __exprType?: T;
  declare readonly __exprAlias?: Alias;

  abstract render(ctx: RenderContext): string;

  /** Base name for a bound parameter; columns override this with their name. */
  parameterName(): string | undefined {
    return undefined;
  }

  /** Wraps this expression in a window function clause. */
  over(spec?: WindowSpec | AnyExpression, ...partitions: AnyExpression[]): SqlExpression<T> {
    let window: WindowSpec | undefined;

    if (spec instanceof WindowSpec) {
      if (partitions.length > 0) {
        throw new SqlBuildError("over() cannot combine a window spec with partition columns");
      }
      window = spec;
    } else if (spec !== undefined) {
      window = partitionBy(spec, ...partitions);
    }

    const source = unwrapAlias(this);
    return new CallbackExpression<T>(
      (ctx) => `${source.render(ctx)} over (${window ? window.render(ctx) : ""})`,
    );
  }

  add(value: unknown): SqlExpression<number> {
    return arithmetic(this, "+", value);
  }

  subtract(value: unknown): SqlExpression<number> {
    return arithmetic(this, "-", value);
  }

  sub(value: unknown): SqlExpression<number> {
    return this.subtract(value);
  }

  multiply(value: unknown): SqlExpression<number> {
    return arithmetic(this, "*", value);
  }

  mul(value: unknown): SqlExpression<number> {
    return this.multiply(value);
  }

  divide(value: unknown): SqlExpression<number> {
    return arithmetic(this, "/", value);
  }

  div(value: unknown): SqlExpression<number> {
    return this.divide(value);
  }

  as<A extends string>(alias: A): SqlExpression<T, A> {
    if (alias.trim() === "") {
      throw new SqlBuildError("alias must not be empty");
    }
    return new AliasedExpression<T, A>(unwrapAlias(this), alias);
  }

  eq(value: unknown): SqlCondition {
    return comparison(this, "=", value);
  }

  neq(value: unknown): SqlCondition {
    return comparison(this, "<>", value);
  }

  gt(value: unknown): SqlCondition {
    return comparison(this, ">", value);
  }

  gte(value: unknown): SqlCondition {
    return comparison(this, ">=", value);
  }

  lt(value: unknown): SqlCondition {
    return comparison(this, "<", value);
  }

  lte(value: unknown): SqlCondition {
    return comparison(this, "<=", value);
  }

  like(pattern: string): SqlCondition {
    return comparison(this, "like", pattern);
  }

  ilike(pattern: string): SqlCondition {
    return comparison(this, "ilike", pattern);
  }

  in(values: readonly unknown[] | SqlNode): SqlCondition {
    return inComparison(this, values);
  }

  notIn(values: readonly unknown[] | SqlNode): SqlCondition {
    return inComparison(this, values, true);
  }

  between(lower: unknown, upper: unknown): SqlCondition {
    return betweenComparison(this, lower, upper);
  }

  isNull(): SqlCondition {
    return isNullComparison(this, false);
  }

  isNotNull(): SqlCondition {
    return isNullComparison(this, true);
  }
}

/** Any expression, including aliased ones, for clauses that strip aliases. */
export type AnyExpression = SqlExpression<unknown, string | undefined>;

/** A SQL node that yields a single value, such as a scalar subquery. */
export interface ScalarNode<T = unknown> extends SqlNode {
  readonly __scalarType?: T;
}

/** Values accepted on the right-hand side of a column comparison. */
export type ComparisonValue<T> = T | SqlExpression<unknown> | ScalarNode<T>;

export class AliasedExpression<T, A extends string> extends SqlExpression<T, A> {
  constructor(
    private readonly source: SqlNode,
    readonly alias: A,
  ) {
    super();
  }

  get inner(): SqlNode {
    return this.source;
  }

  render(ctx: RenderContext): string {
    return `${this.source.render(ctx)} as ${ctx.quote(this.alias)}`;
  }

  override parameterName(): string | undefined {
    return this.inner instanceof SqlExpression ? this.inner.parameterName() : undefined;
  }
}

/** Strips `.as(...)` for clauses that cannot contain an alias. */
export function unwrapAlias(expression: SqlNode): SqlNode {
  let node = expression;
  while (node instanceof AliasedExpression) {
    node = node.inner;
  }
  return node;
}

interface WindowOrderClause {
  expression: SqlNode;
  direction: "asc" | "desc";
  nulls?: "first" | "last";
}

/** A window `partition by` / `order by` specification for `.over(...)`. */
export class WindowSpec implements SqlNode {
  private constructor(
    private readonly partitions: readonly SqlNode[],
    private readonly orders: readonly WindowOrderClause[],
  ) {}

  static partitionBy(...expressions: AnyExpression[]): WindowSpec {
    if (expressions.length === 0) {
      throw new SqlBuildError("partitionBy() requires at least one column");
    }
    return new WindowSpec(expressions.map(unwrapAlias), []);
  }

  orderBy(
    expression: AnyExpression,
    direction: "asc" | "desc" = "asc",
    nulls?: "first" | "last",
  ): WindowSpec {
    return new WindowSpec(this.partitions, [
      ...this.orders,
      { expression: unwrapAlias(expression), direction, nulls },
    ]);
  }

  render(ctx: RenderContext): string {
    const parts: string[] = [];

    if (this.partitions.length > 0) {
      parts.push(`partition by ${this.partitions.map((part) => part.render(ctx)).join(", ")}`);
    }
    if (this.orders.length > 0) {
      parts.push(
        `order by ${this.orders
          .map((order) => {
            const suffix = order.nulls ? ` nulls ${order.nulls}` : "";
            return `${order.expression.render(ctx)} ${order.direction}${suffix}`;
          })
          .join(", ")}`,
      );
    }

    return parts.join(" ");
  }
}

/** Creates a window partition specification. */
export function partitionBy(...expressions: AnyExpression[]): WindowSpec {
  return WindowSpec.partitionBy(...expressions);
}

interface CaseBranch {
  condition: SqlNode;
  value: unknown;
}

interface CaseState {
  branches: readonly CaseBranch[];
  hasElse: boolean;
  elseValue?: unknown;
}

/** A pending `CASE WHEN ...` branch waiting for `then(value)`. */
export class CaseThen<Current> {
  constructor(
    private readonly state: CaseState,
    private readonly condition: SqlNode,
  ) {}

  // biome-ignore lint/suspicious/noThenProperty: fluent CASE syntax intentionally uses then()
  then<Next>(value: Next): CaseBuilder<Current | Next> {
    return new CaseBuilder<Current | Next>({
      ...this.state,
      branches: [...this.state.branches, { condition: this.condition, value }],
    });
  }
}

/** A fluent `CASE WHEN ... THEN ... ELSE ... END` expression builder. */
export class CaseBuilder<Current = never> extends SqlExpression<Current> {
  constructor(private readonly state: CaseState = { branches: [], hasElse: false }) {
    super();
  }

  when<Next>(condition: SqlNode, value: Next): CaseBuilder<Current | Next>;
  when(condition: SqlNode): CaseThen<Current>;
  when<Next>(
    condition: SqlNode,
    ...values: [] | [Next]
  ): CaseBuilder<Current | Next> | CaseThen<Current> {
    const node = unwrapAlias(condition);
    if (values.length === 0) {
      return new CaseThen<Current>(this.state, node);
    }
    return new CaseBuilder<Current | Next>({
      ...this.state,
      branches: [...this.state.branches, { condition: node, value: values[0] }],
    });
  }

  else<Next>(value: Next): CaseBuilder<Current | Next> {
    return new CaseBuilder<Current | Next>({
      ...this.state,
      hasElse: true,
      elseValue: value,
    });
  }

  render(ctx: RenderContext): string {
    if (this.state.branches.length === 0) {
      throw new SqlBuildError("case requires at least one when() branch");
    }

    const parts = ["case"];
    for (const branch of this.state.branches) {
      parts.push(`when ${branch.condition.render(ctx)} then ${renderValue(ctx, branch.value)}`);
    }
    if (this.state.hasElse) {
      parts.push(`else ${renderValue(ctx, this.state.elseValue)}`);
    }
    parts.push("end");
    return parts.join(" ");
  }
}

/** Starts a `CASE` expression with no branches. */
export function caseExpression(): CaseBuilder<never> {
  return new CaseBuilder<never>();
}

/** Starts a `CASE` expression with an initial `WHEN condition THEN value` branch. */
export function caseWhen<Next>(condition: SqlNode, value: Next): CaseBuilder<Next>;
export function caseWhen(condition: SqlNode): CaseThen<never>;
export function caseWhen<Next>(
  condition: SqlNode,
  ...values: [] | [Next]
): CaseBuilder<Next> | CaseThen<never> {
  const node = unwrapAlias(condition);
  if (values.length === 0) {
    return new CaseThen<never>({ branches: [], hasElse: false }, node);
  }
  return new CaseBuilder<Next>({
    branches: [{ condition: node, value: values[0] }],
    hasElse: false,
  });
}

/** Alias for `caseWhen`. */
export const when = caseWhen;

/** A named, typed column that can be expanded from `table.star`. */
export interface ColumnRef extends SqlExpression<unknown> {
  readonly name: string;
  readonly key: string;
  readonly table: TableSource;
}

/** Expands to the table's ordered columns when selected. */
export class StarSelector<Row, TableName extends string = string> {
  declare readonly __starType?: Row;
  declare readonly __tableName?: TableName;

  constructor(
    readonly table: TableSource,
    private readonly getColumns: () => readonly ColumnRef[] = () => [],
  ) {}

  /** The columns this star expands to. */
  columns(): readonly ColumnRef[] {
    return this.getColumns();
  }

  render(ctx: RenderContext): string {
    const columns = this.columns();
    if (columns.length === 0) {
      throw new SqlBuildError(`cannot expand star for ${this.table.referenceName()}: no columns`);
    }
    return columns.map((column) => column.render(ctx)).join(", ");
  }
}

/** Returns true when a node is a named column. */
export function isColumn(node: SqlNode): node is ColumnRef {
  const candidate = node as Partial<ColumnRef>;
  return (
    node instanceof SqlExpression &&
    typeof candidate.name === "string" &&
    typeof candidate.key === "string" &&
    candidate.table !== undefined
  );
}

/** An expression built from a render callback. */
export class CallbackExpression<T> extends SqlExpression<T> {
  constructor(private readonly renderFn: (ctx: RenderContext) => string) {
    super();
  }

  render(ctx: RenderContext): string {
    return this.renderFn(ctx);
  }
}

/** A boolean SQL expression usable in `WHERE`/`HAVING`/`ON`. */
export class SqlCondition extends CallbackExpression<boolean> {}

/** Literal SQL text that is emitted verbatim. */
export class SqlText implements SqlNode {
  constructor(private readonly text: string) {}

  render(): string {
    return this.text;
  }
}

/** A value that is bound as a parameter. */
export class BoundValue implements SqlNode {
  constructor(private readonly value: unknown) {}

  render(ctx: RenderContext): string {
    return ctx.bind(this.value);
  }
}

export function isSqlNode(value: unknown): value is SqlNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "render" in value &&
    typeof (value as { render?: unknown }).render === "function"
  );
}

/** Wraps a node in parentheses, as used for a scalar subquery in a value position. */
class ParenthesizedNode implements SqlNode {
  constructor(private readonly node: SqlNode) {}

  render(ctx: RenderContext): string {
    return `(${this.node.render(ctx)})`;
  }
}

/**
 * Converts any accepted value to a renderable node (the single conversion used
 * by function arguments, `raw()`/`sql`` interpolation, and comparison operands):
 * expressions render as bare SQL with any alias stripped, query-like nodes
 * render parenthesized as scalar subqueries, and plain values are bound as
 * parameters. Internal leaf nodes (`SqlText`, `BoundValue`, stars, window
 * specs) render bare.
 */
export function valueToNode(value: unknown): SqlNode {
  if (!isSqlNode(value)) {
    return new BoundValue(value);
  }
  const node = unwrapAlias(value);
  if (
    node instanceof SqlExpression ||
    node instanceof SqlText ||
    node instanceof BoundValue ||
    node instanceof StarSelector ||
    node instanceof WindowSpec
  ) {
    return node;
  }
  return new ParenthesizedNode(node);
}

/**
 * Attaches a column as an own property of `target` (table or subquery source).
 * Throws when the key is empty or would shadow an existing property or method
 * (for example `as`, `star`, `render`, or a duplicate projected column), which
 * would otherwise silently overwrite the member.
 */
export function attachColumn(target: object, key: string, value: unknown): void {
  if (key.trim() === "") {
    throw new SqlBuildError("column key must not be empty");
  }
  if (key in target) {
    throw new SqlBuildError(`column "${key}" conflicts with a reserved property name`);
  }
  Object.defineProperty(target, key, {
    value,
    writable: true,
    configurable: true,
    enumerable: true,
  });
}

/** Renders an expression as SQL, binds a plain value, or wraps a subquery. */
export function renderValue(ctx: RenderContext, value: unknown, name?: string): string {
  if (isSqlNode(value)) {
    return valueToNode(value).render(ctx);
  }
  return ctx.bind(value, name);
}

class ArithmeticExpression extends SqlExpression<number> {
  constructor(
    private readonly left: SqlNode,
    private readonly operator: string,
    private readonly right: unknown,
  ) {
    super();
  }

  override parameterName(): string | undefined {
    return this.left instanceof SqlExpression ? this.left.parameterName() : undefined;
  }

  render(ctx: RenderContext): string {
    const name = this.parameterName();
    return `${renderArithmeticOperand(ctx, this.left, name)} ${this.operator} ${renderArithmeticOperand(
      ctx,
      this.right,
      name,
    )}`;
  }
}

function renderArithmeticOperand(ctx: RenderContext, value: unknown, name?: string): string {
  if (value instanceof ArithmeticExpression) {
    return `(${value.render(ctx)})`;
  }
  return renderValue(ctx, value, name);
}

function arithmetic(left: SqlNode, operator: string, right: unknown): SqlExpression<number> {
  return new ArithmeticExpression(unwrapAlias(left), operator, right);
}

export function add(left: SqlNode, right: unknown): SqlExpression<number> {
  return arithmetic(left, "+", right);
}

export function subtract(left: SqlNode, right: unknown): SqlExpression<number> {
  return arithmetic(left, "-", right);
}

export function sub(left: SqlNode, right: unknown): SqlExpression<number> {
  return subtract(left, right);
}

export function multiply(left: SqlNode, right: unknown): SqlExpression<number> {
  return arithmetic(left, "*", right);
}

export function mul(left: SqlNode, right: unknown): SqlExpression<number> {
  return multiply(left, right);
}

export function divide(left: SqlNode, right: unknown): SqlExpression<number> {
  return arithmetic(left, "/", right);
}

export function div(left: SqlNode, right: unknown): SqlExpression<number> {
  return divide(left, right);
}

export function comparison(left: SqlNode, operator: string, right: unknown): SqlCondition {
  const leftNode = unwrapAlias(left);
  const name = parameterName(leftNode);
  return new SqlCondition((ctx) => {
    const leftSql = leftNode.render(ctx);
    const rightSql = renderValue(ctx, right, name);

    if (operator === "ilike") {
      return ctx.dialect.ilike
        ? ctx.dialect.ilike(leftSql, rightSql)
        : `${leftSql} ilike ${rightSql}`;
    }

    return `${leftSql} ${operator} ${rightSql}`;
  });
}

export function isNullComparison(left: SqlNode, negate: boolean): SqlCondition {
  const leftNode = unwrapAlias(left);
  return new SqlCondition((ctx) => `${leftNode.render(ctx)} is ${negate ? "not " : ""}null`);
}

export function betweenComparison(left: SqlNode, lower: unknown, upper: unknown): SqlCondition {
  const leftNode = unwrapAlias(left);
  const name = parameterName(leftNode);
  return new SqlCondition(
    (ctx) =>
      `${leftNode.render(ctx)} between ${renderValue(ctx, lower, name)} and ${renderValue(
        ctx,
        upper,
        name,
      )}`,
  );
}

function parameterName(node: SqlNode): string | undefined {
  return node instanceof SqlExpression ? node.parameterName() : undefined;
}

export function inComparison<T>(
  left: SqlNode,
  values: readonly T[] | SqlNode,
  negate = false,
): SqlCondition {
  if (Array.isArray(values) && values.length === 0) {
    throw new SqlBuildError(`${negate ? "notIn" : "in"}() requires at least one value`);
  }

  const leftNode = unwrapAlias(left);
  const name = parameterName(leftNode);
  return new SqlCondition((ctx) => {
    const keyword = negate ? "not in" : "in";
    const right = isSqlNode(values)
      ? unwrapAlias(values).render(ctx)
      : values.map((value) => renderValue(ctx, value, name)).join(", ");
    return `${leftNode.render(ctx)} ${keyword} (${right})`;
  });
}
