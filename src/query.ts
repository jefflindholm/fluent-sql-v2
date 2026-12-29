import { comparison } from "./conditions";
import { postgres } from "./dialect";
import type { Dialect } from "./dialect";
import { SqlBuildError } from "./errors";
import {
  AliasedExpression,
  RenderContext,
  StarSelector,
  attachColumn,
  isColumn,
  unwrapAlias,
} from "./expression";
import type { AnyExpression, SqlExpression, SqlNode, TableSource } from "./expression";
import { SqlCol, snakeCase } from "./table";
import type { RowFromItems, SelectItem, SubqueryColumns } from "./table";

type EmptyRow = Record<never, never>;

/** Minimal query shape accepted by CTEs and set operations. */
interface QueryInput extends SqlNode {
  projectedColumns(): { key: string; name: string }[];
}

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

interface CteClause {
  name: string;
  query: QueryInput;
}

export type SetOperationKind = "union" | "union all" | "intersect" | "except";

interface SetOperationClause {
  kind: SetOperationKind;
  query: QueryInput;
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
  distinctOn: SqlNode[];
  ctes: CteClause[];
  setOperations: SetOperationClause[];
  limit?: number;
  offset?: number;
}

type TableNameOf<T> = T extends { readonly __tableName?: infer N extends string } ? N : never;

type NullifyRow<Row> = { [K in keyof Row]: Row[K] | null };

/**
 * An immutable `SELECT` statement. Every builder method returns a new query.
 */
export class SqlQuery<
  Row = EmptyRow,
  NullableTables extends string = never,
  JoinedTables extends string = never,
> implements SqlNode
{
  declare readonly __scalarType?: Row[keyof Row];

  private constructor(private readonly state: QueryState) {}

  static from<Table extends TableSource>(
    table: Table,
  ): SqlQuery<EmptyRow, never, TableNameOf<Table>> {
    return new SqlQuery<EmptyRow, never, TableNameOf<Table>>({
      from: table,
      selects: [],
      joins: [],
      wheres: [],
      groups: [],
      havings: [],
      orders: [],
      distinct: false,
      distinctOn: [],
      ctes: [],
      setOperations: [],
    });
  }

  private clone<
    NextRow = Row,
    NextNullable extends string = NullableTables,
    NextJoined extends string = JoinedTables,
  >(patch: Partial<QueryState>): SqlQuery<NextRow, NextNullable, NextJoined> {
    return new SqlQuery<NextRow, NextNullable, NextJoined>({ ...this.state, ...patch });
  }

  private assertComplete(): void {
    const last = this.state.joins[this.state.joins.length - 1];
    if (last && last.kind !== "cross" && !last.on && !last.using) {
      throw new SqlBuildError("join requires on() or using() before adding another clause");
    }
  }

  select<const Items extends readonly [SelectItem, ...SelectItem[]]>(
    ...items: Items
  ): SqlQuery<Row & RowFromItems<Items, NullableTables>, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone<Row & RowFromItems<Items, NullableTables>, NullableTables, JoinedTables>({
      selects: [...this.state.selects, ...items],
    });
  }

  /**
   * Removes a column from the selection. A matching `table.star` is expanded
   * into the table's columns with the removed column omitted. Throws when the
   * column is not part of the current selection.
   */
  removeColumn<Name extends string, T>(
    column: SqlCol<T, Name>,
  ): SqlQuery<Omit<Row, Name>, NullableTables, JoinedTables> {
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

    return this.clone<Omit<Row, Name>, NullableTables, JoinedTables>({ selects });
  }

  where(condition: SqlNode): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone({ wheres: [...this.state.wheres, unwrapAlias(condition)] });
  }

  innerJoin<Table extends TableSource>(
    table: Table,
  ): SqlQuery<Row, NullableTables, JoinedTables | TableNameOf<Table>> {
    return this.addJoin<Row, NullableTables, JoinedTables | TableNameOf<Table>>("inner", table);
  }

  leftJoin<Table extends TableSource>(
    table: Table,
  ): SqlQuery<Row, NullableTables | TableNameOf<Table>, JoinedTables | TableNameOf<Table>> {
    return this.addJoin<
      Row,
      NullableTables | TableNameOf<Table>,
      JoinedTables | TableNameOf<Table>
    >("left", table);
  }

  rightJoin<Table extends TableSource>(
    table: Table,
  ): SqlQuery<
    NullifyRow<Row>,
    NullableTables | Exclude<JoinedTables, TableNameOf<Table>>,
    JoinedTables | TableNameOf<Table>
  > {
    return this.addJoin<
      NullifyRow<Row>,
      NullableTables | Exclude<JoinedTables, TableNameOf<Table>>,
      JoinedTables | TableNameOf<Table>
    >("right", table);
  }

  fullJoin<Table extends TableSource>(
    table: Table,
  ): SqlQuery<
    NullifyRow<Row>,
    NullableTables | JoinedTables | TableNameOf<Table>,
    JoinedTables | TableNameOf<Table>
  > {
    return this.addJoin<
      NullifyRow<Row>,
      NullableTables | JoinedTables | TableNameOf<Table>,
      JoinedTables | TableNameOf<Table>
    >("full", table);
  }

  crossJoin<Table extends TableSource>(
    table: Table,
  ): SqlQuery<Row, NullableTables, JoinedTables | TableNameOf<Table>> {
    return this.addJoin<Row, NullableTables, JoinedTables | TableNameOf<Table>>("cross", table);
  }

  private addJoin<
    NextRow = Row,
    NextNullable extends string = NullableTables,
    NextJoined extends string = JoinedTables,
  >(kind: JoinKind, table: TableSource): SqlQuery<NextRow, NextNullable, NextJoined> {
    this.assertComplete();
    return this.clone<NextRow, NextNullable, NextJoined>({
      joins: [...this.state.joins, { kind, table }],
    });
  }

  on(
    left: SqlExpression<unknown>,
    right: SqlExpression<unknown>,
  ): SqlQuery<Row, NullableTables, JoinedTables> {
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

  using(
    ...columns: ReadonlyArray<string | SqlCol<unknown, string>>
  ): SqlQuery<Row, NullableTables, JoinedTables> {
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

  groupBy(...expressions: AnyExpression[]): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone({ groups: [...this.state.groups, ...expressions.map(unwrapAlias)] });
  }

  having(condition: SqlNode): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone({ havings: [...this.state.havings, unwrapAlias(condition)] });
  }

  orderBy(
    expression: AnyExpression,
    direction: "asc" | "desc" = "asc",
    nulls?: "first" | "last",
  ): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone({
      orders: [...this.state.orders, { expression: unwrapAlias(expression), direction, nulls }],
    });
  }

  limit(count: number): SqlQuery<Row, NullableTables, JoinedTables> {
    assertNonNegative("limit", count);
    this.assertComplete();
    return this.clone({ limit: count });
  }

  offset(count: number): SqlQuery<Row, NullableTables, JoinedTables> {
    assertNonNegative("offset", count);
    this.assertComplete();
    return this.clone({ offset: count });
  }

  distinct(): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    return this.clone({ distinct: true });
  }

  /** Postgres `DISTINCT ON (...)`; aliases are stripped. */
  distinctOn(...expressions: AnyExpression[]): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    if (expressions.length === 0) {
      throw new SqlBuildError("distinctOn() requires at least one column");
    }
    return this.clone({ distinctOn: expressions.map(unwrapAlias) });
  }

  /** Prepends a common table expression (`WITH name AS (...)`). */
  with(name: string, query: QueryInput): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();
    if (name.trim() === "") {
      throw new SqlBuildError("CTE name must not be empty");
    }
    return this.clone({ ctes: [...this.state.ctes, { name, query }] });
  }

  union(query: QueryInput): SqlQuery<Row, NullableTables, JoinedTables> {
    return this.addSetOperation("union", query);
  }

  unionAll(query: QueryInput): SqlQuery<Row, NullableTables, JoinedTables> {
    return this.addSetOperation("union all", query);
  }

  intersect(query: QueryInput): SqlQuery<Row, NullableTables, JoinedTables> {
    return this.addSetOperation("intersect", query);
  }

  except(query: QueryInput): SqlQuery<Row, NullableTables, JoinedTables> {
    return this.addSetOperation("except", query);
  }

  private addSetOperation(
    kind: SetOperationKind,
    query: QueryInput,
  ): SqlQuery<Row, NullableTables, JoinedTables> {
    this.assertComplete();

    const leftWidth = this.selectionWidth();
    const rightWidth = query.projectedColumns().length;
    if (leftWidth !== rightWidth) {
      throw new SqlBuildError(
        `${kind} requires matching column counts (${leftWidth} vs ${rightWidth})`,
      );
    }

    return this.clone({
      setOperations: [...this.state.setOperations, { kind, query }],
    });
  }

  private selectionWidth(): number {
    return this.state.selects.reduce(
      (width, item) => width + (item instanceof StarSelector ? item.columns().length : 1),
      0,
    );
  }

  /** Uses this query as a table source or aliased scalar subquery. */
  as<A extends string>(alias: A): SubquerySource<Row, A> & SubqueryColumns<Row, A> {
    if (alias.trim() === "") {
      throw new SqlBuildError("alias must not be empty");
    }
    return new SubquerySource(this, alias) as SubquerySource<Row, A> & SubqueryColumns<Row, A>;
  }

  /** @internal The output columns of this query's selection. */
  projectedColumns(): { key: string; name: string }[] {
    const projected: { key: string; name: string }[] = [];

    for (const item of this.state.selects) {
      if (item instanceof StarSelector) {
        for (const column of item.columns()) {
          projected.push({ key: snakeCase(column.key), name: column.name });
        }
      } else if (item instanceof AliasedExpression) {
        projected.push({ key: item.alias, name: item.alias });
      } else if (isColumn(item)) {
        projected.push({ key: snakeCase(item.key), name: item.name });
      } else if (item instanceof SubquerySource) {
        projected.push({ key: item.alias, name: item.alias });
      } else {
        projected.push({ key: "value", name: "value" });
      }
    }

    return projected;
  }

  render(ctx: RenderContext): string {
    return this.renderStatement(ctx, false);
  }

  toSql(dialect: Dialect = postgres): { sql: string; params: Record<string, unknown> } {
    const ctx = new RenderContext(dialect);
    const sql = this.render(ctx);
    return { sql, params: ctx.params };
  }

  /** Returns the SQL formatted across multiple indented lines for debugging. */
  toPrettySql(dialect: Dialect = postgres): string {
    const ctx = new RenderContext(dialect);
    return this.renderStatement(ctx, true);
  }

  private renderStatement(ctx: RenderContext, pretty: boolean): string {
    this.assertComplete();

    if (this.state.selects.length === 0) {
      throw new SqlBuildError("query must select at least one column");
    }

    const parts: string[] = [];
    const ctePrefix = this.renderCtes(ctx, pretty);
    if (ctePrefix) {
      parts.push(ctePrefix);
    }

    const clauses: string[] = [];
    let selectHead = "select";
    if (this.state.distinctOn.length > 0) {
      if (ctx.dialect.supportsDistinctOn === false) {
        throw new SqlBuildError(`distinctOn() is not supported by the ${ctx.dialect.name} dialect`);
      }
      selectHead += ` distinct on (${renderAll(ctx, this.state.distinctOn, ", ")})`;
    } else if (this.state.distinct) {
      selectHead += " distinct";
    }

    const selections = this.state.selects.map((item) =>
      item instanceof SubquerySource ? item.renderSource(ctx) : item.render(ctx),
    );
    clauses.push(`${selectHead} ${pretty ? selections.join(",\n  ") : selections.join(", ")}`);
    clauses.push(`from ${this.state.from.renderSource(ctx)}`);

    for (const join of this.state.joins) {
      clauses.push(renderJoin(ctx, join));
    }
    if (this.state.wheres.length > 0) {
      clauses.push(`where ${renderAll(ctx, this.state.wheres, " and ")}`);
    }
    if (this.state.groups.length > 0) {
      clauses.push(`group by ${renderAll(ctx, this.state.groups, ", ")}`);
    }
    if (this.state.havings.length > 0) {
      clauses.push(`having ${renderAll(ctx, this.state.havings, " and ")}`);
    }

    parts.push(clauses.join(pretty ? "\n" : " "));

    for (const operation of this.state.setOperations) {
      parts.push(`${operation.kind} (${operation.query.render(ctx)})`);
    }

    const hasOrderBy = this.state.orders.length > 0;
    if (hasOrderBy) {
      parts.push(
        `order by ${this.state.orders
          .map((order) => {
            if (order.nulls && ctx.dialect.supportsNullsOrdering === false) {
              throw new SqlBuildError(
                `nulls ${order.nulls} is not supported by the ${ctx.dialect.name} dialect`,
              );
            }
            const suffix = order.nulls ? ` nulls ${order.nulls}` : "";
            return `${order.expression.render(ctx)} ${order.direction}${suffix}`;
          })
          .join(", ")}`,
      );
    }

    const pagination = ctx.dialect.pagination?.(this.state.limit, this.state.offset, hasOrderBy);
    if (pagination?.orderBy) {
      parts.push(pagination.orderBy);
    }
    if (pagination?.clause) {
      parts.push(pagination.clause);
    } else {
      if (this.state.limit !== undefined) {
        parts.push(`limit ${this.state.limit}`);
      }
      if (this.state.offset !== undefined) {
        parts.push(`offset ${this.state.offset}`);
      }
    }

    return parts.join(pretty ? "\n" : " ");
  }

  private renderCtes(ctx: RenderContext, pretty: boolean): string | undefined {
    if (this.state.ctes.length === 0) {
      return undefined;
    }

    const ctes = this.state.ctes.map(
      (cte) => `${ctx.quote(cte.name)} as (${cte.query.render(ctx)})`,
    );
    return pretty ? `with ${ctes.join(",\n")}` : `with ${ctes.join(", ")}`;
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
      this.state.distinctOn.length > 0 ||
      this.state.groups.length > 0 ||
      this.state.havings.length > 0 ||
      this.state.setOperations.length > 0 ||
      this.state.limit !== undefined ||
      this.state.offset !== undefined
    ) {
      return `select count(*) from (${this.render(ctx)}) as ${ctx.quote("count")}`;
    }

    const ctePrefix = this.renderCtes(ctx, false);
    const parts = ctePrefix
      ? [ctePrefix, "select count(*)", `from ${this.state.from.renderSource(ctx)}`]
      : ["select count(*)", `from ${this.state.from.renderSource(ctx)}`];

    for (const join of this.state.joins) {
      parts.push(renderJoin(ctx, join));
    }
    if (this.state.wheres.length > 0) {
      parts.push(`where ${renderAll(ctx, this.state.wheres, " and ")}`);
    }

    return parts.join(" ");
  }
}

/** A subquery exposed as a table source or aliased scalar expression. */
export class SubquerySource<Row = unknown, Alias extends string = string>
  implements TableSource, SqlNode
{
  declare readonly __scalarAlias: Alias;
  declare readonly __scalarType?: Row[keyof Row];
  declare readonly __tableName?: Alias;

  constructor(
    private readonly query: SqlQuery<Row>,
    readonly alias: Alias,
  ) {
    for (const projected of query.projectedColumns()) {
      const column = new SqlCol<unknown, string>(this, projected.name, projected.key);
      attachColumn(this, projected.key, column);
    }
  }

  qualifiedName(ctx: RenderContext): string {
    return ctx.quote(this.alias);
  }

  referenceName(): string {
    return this.alias;
  }

  render(ctx: RenderContext): string {
    return this.query.render(ctx);
  }

  renderSource(ctx: RenderContext): string {
    return `(${this.query.render(ctx)}) as ${ctx.quote(this.alias)}`;
  }
}

function renderJoin(ctx: RenderContext, join: JoinClause): string {
  if (join.kind === "full" && ctx.dialect.supportsFullJoin === false) {
    throw new SqlBuildError(`full join is not supported by the ${ctx.dialect.name} dialect`);
  }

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
