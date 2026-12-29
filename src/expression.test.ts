import { describe, expect, it } from "vitest";
import { add, caseExpression, caseWhen, partitionBy } from "./expression";
import {
  all,
  any,
  concat,
  count,
  currentDate,
  currentTimestamp,
  dateTrunc,
  extract,
  greatest,
  least,
  length,
  lower,
  now,
  nullif,
  replace,
  substring,
  trim,
  upper,
} from "./functions";
import { col, table } from "./table";

const events = table("events", {
  id: col<number>(),
  name: col<string>(),
  createdAt: col<string>(),
});

describe("expressions", () => {
  it("renders arithmetic with correct parenthesization", () => {
    const query = events.select(
      events.id.add(1).as("next_id"),
      events.id.add(1).multiply(2).as("score"),
      add(events.id, events.id).as("double_id"),
    );

    expect(query.toSql()).toEqual({
      sql:
        'select "events"."id" + :events_id as "next_id", ' +
        '("events"."id" + :events_id_2) * :events_id_3 as "score", ' +
        '"events"."id" + "events"."id" as "double_id" from "events"',
      params: { events_id: 1, events_id_2: 1, events_id_3: 2 },
    });
  });

  it("renders CASE expressions with when/then/else", () => {
    const query = events.select(
      caseWhen(events.id.gt(10), "big").when(events.id.gt(5), "medium").else("small").as("size"),
      caseWhen(events.id.gt(100)).then("huge").else("normal").as("flag"),
    );

    expect(query.toSql()).toEqual({
      sql:
        'select case when "events"."id" > :events_id then :p1 ' +
        'when "events"."id" > :events_id_2 then :p2 else :p3 end as "size", ' +
        'case when "events"."id" > :events_id_3 then :p4 else :p5 end as "flag" from "events"',
      params: {
        events_id: 10,
        p1: "big",
        events_id_2: 5,
        p2: "medium",
        p3: "small",
        events_id_3: 100,
        p4: "huge",
        p5: "normal",
      },
    });
  });

  it("strips aliases when aliased expressions are composed", () => {
    const compared = events.select(events.id).where(events.name.as("n").eq("x"));
    expect(compared.toSql()).toEqual({
      sql: 'select "events"."id" from "events" where "events"."name" = :events_name',
      params: { events_name: "x" },
    });

    const arithmetic = events.select(
      events.id.as("i").add(1).as("next"),
      events.id.add(events.id.as("other")).as("double"),
    );
    expect(arithmetic.toSql()).toEqual({
      sql:
        'select "events"."id" + :events_id as "next", ' +
        '"events"."id" + "events"."id" as "double" from "events"',
      params: { events_id: 1 },
    });

    const windowed = events.select(
      count(events.id)
        .as("ignored")
        .over(partitionBy(events.name.as("n")))
        .as("total"),
    );
    expect(windowed.toSql().sql).toBe(
      'select count("events"."id") over (partition by "events"."name") as "total" from "events"',
    );

    const aliasedCondition = events.select(events.id).where(events.id.eq(1).as("c"));
    expect(aliasedCondition.toSql().sql).toBe(
      'select "events"."id" from "events" where "events"."id" = :events_id',
    );

    const caseQuery = events.select(caseWhen(events.id.gt(1).as("c"), "big").as("size"));
    expect(caseQuery.toSql()).toEqual({
      sql: 'select case when "events"."id" > :events_id then :p1 end as "size" from "events"',
      params: { events_id: 1, p1: "big" },
    });
  });

  it("keeps only the latest alias and strips aliases in function arguments", () => {
    const query = events.select(events.name.as("a").as("b"), lower(events.name.as("n")).as("low"));

    expect(query.toSql().sql).toBe(
      'select "events"."name" as "b", lower("events"."name") as "low" from "events"',
    );
  });

  it("rejects an empty CASE expression", () => {
    expect(() => events.select(caseExpression()).toSql()).toThrow(/at least one when/);
  });

  it("renders string functions", () => {
    const query = events.select(
      upper(events.name).as("up"),
      lower(events.name).as("low"),
      trim(events.name).as("trimmed"),
      length(events.name).as("len"),
      concat(events.name, "-", "x").as("label"),
      substring(events.name, 1, 3).as("prefix"),
      replace(events.name, "a", "b").as("replaced"),
    );

    expect(query.toSql()).toEqual({
      sql:
        'select upper("events"."name") as "up", ' +
        'lower("events"."name") as "low", ' +
        'trim("events"."name") as "trimmed", ' +
        'length("events"."name") as "len", ' +
        'concat("events"."name", :p1, :p2) as "label", ' +
        'substring("events"."name", :p3, :p4) as "prefix", ' +
        'replace("events"."name", :p5, :p6) as "replaced" from "events"',
      params: { p1: "-", p2: "x", p3: 1, p4: 3, p5: "a", p6: "b" },
    });
  });

  it("renders date functions", () => {
    const query = events.select(
      now().as("now"),
      currentDate().as("today"),
      currentTimestamp().as("at"),
      dateTrunc("day", events.createdAt).as("day"),
      extract("year", events.createdAt).as("year"),
    );

    expect(query.toSql()).toEqual({
      sql:
        'select now() as "now", current_date as "today", current_timestamp as "at", ' +
        'date_trunc(:p1, "events"."created_at") as "day", ' +
        'extract(year from "events"."created_at") as "year" from "events"',
      params: { p1: "day" },
    });
  });

  it("renders NULLIF, GREATEST, and LEAST", () => {
    const query = events.select(
      nullif(events.name, "unknown").as("name"),
      greatest(events.id, events.id).as("max_id"),
      least(events.id, events.id).as("min_id"),
    );

    expect(query.toSql()).toEqual({
      sql:
        'select nullif("events"."name", :p1) as "name", ' +
        'greatest("events"."id", "events"."id") as "max_id", ' +
        'least("events"."id", "events"."id") as "min_id" from "events"',
      params: { p1: "unknown" },
    });
  });

  it("renders ANY and ALL subqueries and arrays", () => {
    const ids = events.select(events.id).where(events.id.gt(0));
    const query = events
      .select(events.id)
      .where(events.id.eq(any(ids)))
      .where(events.id.neq(all(ids)))
      .where(events.id.eq(any([1, 2])));

    expect(query.toSql()).toEqual({
      sql:
        'select "events"."id" from "events" where ' +
        '"events"."id" = any (select "events"."id" from "events" ' +
        'where "events"."id" > :events_id) ' +
        'and "events"."id" <> all (select "events"."id" from "events" ' +
        'where "events"."id" > :events_id_2) ' +
        'and "events"."id" = any (array[:p1, :p2])',
      params: { events_id: 0, events_id_2: 0, p1: 1, p2: 2 },
    });
  });
});
