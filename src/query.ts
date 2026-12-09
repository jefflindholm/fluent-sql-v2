import { comparison } from "./conditions";
import { postgres } from "./dialect";
import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";
import { RenderContext, StarSelector, isColumn, unwrapAlias } from "./expression";
import type { AnyExpression, SqlExpression, SqlNode, TableSource } from "./expression";
import type { RowFromItems, SelectItem, SqlCol } from "./table";

type EmptyRow = Record<never, never>;

export type JoinKind = "inner" | "left" | "right" | "full" | "cross";

interface JoinClause {
  kind: JoinKind;
  table: TableSource;
  on?: SqlNode;
  using?: readonly string[];
}

interface OrderClause {
  expression: SqlNode;
  direction: "asc" | "desc";
  nulls?: "first" | "last";
}

interface QueryState {
  from: TableSource;
  selects: SelectItem[];
  joins: JoinClause[];
  wheres: SqlNode[];
  groups: SqlNode[];
  havings: SqlNode[];
  orders: OrderClause[];
  distinct: boolean;
  limit?: number;
  offset?: number;
}

/**
 * An immutable `SELECT` statement. Every builder method returns a new query.
 */
export class SqlQuery<Row = EmptyRow> implements SqlNode {
  private constructor(private readonly state: QueryState) {}

  static from(table: TableSource): SqlQuery<EmptyRow> {
    return new SqlQuery<EmptyRow>({
      from: table,
      selects: [],
      joins: [],
      wheres: [],
      groups: [],
      havings: [],
      orders: [],
      distinct: false,
    });
  }

  private clone<NextRow = Row>(patch: Partial<QueryState>): SqlQuery<NextRow> {
    return new SqlQuery<NextRow>({ ...this.state, ...patch });
  }

  private assertComplete(): void {
    const last = this.state.joins[this.state.joins.length - 1];
    if (last && last.kind !== "cross" && !last.on && !last.using) {
      throw new SqlBuildError("join requires on() or using() before adding another clause");
    }
  }

  select<const Items extends readonly [SelectItem, ...SelectItem[]]>(
    ...items: Items
  ): SqlQuery<Row & RowFromItems<Items>> {
    this.assertComplete();
    return this.clone<Row & RowFromItems<Items>>({
      selects: [...this.state.selects, ...items],
    });
  }

  /**
   * Removes a column from the selection. A matching `table.star` is expanded
   * into the table's columns with the removed column omitted. Throws when the
   * column is not part of the current selection.
   */
  removeColumn<Name extends string, T>(column: SqlCol<T, Name>): SqlQuery<Omit<Row, Name>> {
    this.assertComplete();

    const selects: SelectItem[] = [];
    let removed = false;

    for (const item of this.state.selects) {
      if (item instanceof StarSelector && item.table === column.table) {
        const columns = item.columns();
        if (!columns.some((candidate) => candidate.name === column.name)) {
          throw new SqlBuildError(`column "${column.name}" is not in the selected column list`);
        }
        selects.push(...columns.filter((candidate) => candidate.name !== column.name));
        removed = true;
        continue;
      }

      const inner = unwrapAlias(item);
      if (isColumn(inner) && inner.table === column.table && inner.name === column.name) {
        removed = true;
        continue;
      }

      selects.push(item);
    }

    if (!removed) {
      throw new SqlBuildError(`column "${column.name}" is not in the selected column list`);
    }
    if (selects.length === 0) {
      throw new SqlBuildError("removeColumn() would leave no selected columns");
    }

    return this.clone<Omit<Row, Name>>({ selects });
  }

  where(condition: SqlNode): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ wheres: [...this.state.wheres, condition] });
  }

  innerJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("inner", table);
  }

  leftJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("left", table);
  }

  rightJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("right", table);
  }

  fullJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("full", table);
  }

  crossJoin(table: TableSource): SqlQuery<Row> {
    return this.addJoin("cross", table);
  }

  private addJoin(kind: JoinKind, table: TableSource): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ joins: [...this.state.joins, { kind, table }] });
  }

  on(left: SqlExpression<unknown>, right: SqlExpression<unknown>): SqlQuery<Row> {
    const joins = [...this.state.joins];
    const last = joins[joins.length - 1];
    if (!last) {
      throw new SqlBuildError("on() must follow a join");
    }
    if (last.kind === "cross") {
      throw new SqlBuildError("cross join does not take an on() or using() condition");
    }
    if (last.on || last.using) {
      throw new SqlBuildError("join already has an on() or using() condition");
    }
    joins[joins.length - 1] = { ...last, on: comparison(left, "=", right) };
    return this.clone({ joins });
  }

  using(...columns: ReadonlyArray<string | SqlCol<unknown, string>>): SqlQuery<Row> {
    const joins = [...this.state.joins];
    const last = joins[joins.length - 1];
    if (!last) {
      throw new SqlBuildError("using() must follow a join");
    }
    if (last.kind === "cross") {
      throw new SqlBuildError("cross join does not take an on() or using() condition");
    }
    if (columns.length === 0) {
      throw new SqlBuildError("using() requires at least one column");
    }
    if (last.on || last.using) {
      throw new SqlBuildError("join already has an on() or using() condition");
    }
    const names = columns.map((column) => (typeof column === "string" ? column : column.name));
    joins[joins.length - 1] = { ...last, using: names };
    return this.clone({ joins });
  }

  groupBy(...expressions: AnyExpression[]): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ groups: [...this.state.groups, ...expressions.map(unwrapAlias)] });
  }

  having(condition: SqlNode): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ havings: [...this.state.havings, condition] });
  }

  orderBy(
    expression: AnyExpression,
    direction: "asc" | "desc" = "asc",
    nulls?: "first" | "last",
  ): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({
      orders: [...this.state.orders, { expression: unwrapAlias(expression), direction, nulls }],
    });
  }

  limit(count: number): SqlQuery<Row> {
    assertNonNegative("limit", count);
    this.assertComplete();
    return this.clone({ limit: count });
  }

  offset(count: number): SqlQuery<Row> {
    assertNonNegative("offset", count);
    this.assertComplete();
    return this.clone({ offset: count });
  }

  distinct(): SqlQuery<Row> {
    this.assertComplete();
    return this.clone({ distinct: true });
  }

  /** Uses this query as a table source, e.g. in `FROM` or a join. */
  as(alias: string): SubquerySource {
    return new SubquerySource(this, alias);
  }

  render(ctx: RenderContext): string {
    this.assertComplete();

    const parts: string[] = [];
    const selections =
      this.state.selects.length > 0
        ? this.state.selects.map((item) => item.render(ctx)).join(", ")
        : "*";

    parts.push(`select ${this.state.distinct ? "distinct " : ""}${selections}`);
    parts.push(`from ${this.state.from.renderSource(ctx)}`);

    for (const join of this.state.joins) {
      parts.push(renderJoin(ctx, join));
    }

    if (this.state.wheres.length > 0) {
      parts.push(`where ${renderAll(ctx, this.state.wheres, " and ")}`);
    }
    if (this.state.groups.length > 0) {
      parts.push(`group by ${renderAll(ctx, this.state.groups, ", ")}`);
    }
    if (this.state.havings.length > 0) {
      parts.push(`having ${renderAll(ctx, this.state.havings, " and ")}`);
    }
    if (this.state.orders.length > 0) {
      parts.push(
        `order by ${this.state.orders
          .map((order) => {
            const suffix = order.nulls ? ` nulls ${order.nulls}` : "";
            return `${order.expression.render(ctx)} ${order.direction}${suffix}`;
          })
          .join(", ")}`,
      );
    }
    if (this.state.limit !== undefined) {
      parts.push(`limit ${this.state.limit}`);
    }
    if (this.state.offset !== undefined) {
      parts.push(`offset ${this.state.offset}`);
    }

    return parts.join(" ");
  }

  toSql(dialect: Dialect = postgres): { sql: string; params: Record<string, unknown> } {
    const ctx = new RenderContext(dialect);
    const sql = this.render(ctx);
    return { sql, params: ctx.params };
  }

  /**
   * Renders a `count(*)` query for the rows this query would return.
   * Simple queries keep the joins/`WHERE`; queries with `distinct`, grouping,
   * `having`, `limit`, or `offset` are counted through a subquery.
   */
  toCountSql(dialect: Dialect = postgres): { sql: string; params: Record<string, unknown> } {
    const ctx = new RenderContext(dialect);
    const sql = this.renderCount(ctx);
    return { sql, params: ctx.params };
  }

  private renderCount(ctx: RenderContext): string {
    this.assertComplete();

    if (
      this.state.distinct ||
      this.state.groups.length > 0 ||
      this.state.havings.length > 0 ||
      this.state.limit !== undefined ||
      this.state.offset !== undefined
    ) {
      return `select count(*) from (${this.render(ctx)}) as ${ctx.quote("count")}`;
    }

    const parts = ["select count(*)", `from ${this.state.from.renderSource(ctx)}`];

    for (const join of this.state.joins) {
      parts.push(renderJoin(ctx, join));
    }
    if (this.state.wheres.length > 0) {
      parts.push(`where ${renderAll(ctx, this.state.wheres, " and ")}`);
    }

    return parts.join(" ");
  }
}

/** A subquery exposed as a table source. */
export class SubquerySource implements TableSource {
  constructor(
    private readonly query: SqlQuery<unknown>,
    readonly alias: string,
  ) {}

  qualifiedName(ctx: RenderContext): string {
    return ctx.quote(this.alias);
  }

  referenceName(): string {
    return this.alias;
  }

  renderSource(ctx: RenderContext): string {
    return `(${this.query.render(ctx)}) as ${ctx.quote(this.alias)}`;
  }
}

function renderJoin(ctx: RenderContext, join: JoinClause): string {
  const head = `${join.kind} join ${join.table.renderSource(ctx)}`;
  if (join.kind === "cross") {
    if (join.on || join.using) {
      throw new SqlBuildError("cross join does not take an on() or using() condition");
    }
    return head;
  }
  if (join.on) {
    return `${head} on ${join.on.render(ctx)}`;
  }
  if (join.using) {
    return `${head} using (${join.using.map((name) => ctx.quote(name)).join(", ")})`;
  }
  throw new SqlBuildError(`${join.kind} join requires an on() or using() condition`);
}

function renderAll(ctx: RenderContext, nodes: readonly SqlNode[], separator: string): string {
  return nodes.map((node) => node.render(ctx)).join(separator);
}

function assertNonNegative(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new SqlBuildError(`${name} must be a non-negative integer`);
  }
}
