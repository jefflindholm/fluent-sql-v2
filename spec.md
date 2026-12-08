# description
I want to build a typescript library for building SQL statements, if a fluid style.

```
let query = users.select(Users.star).where(users.id.eq(10)).left_join(user-types).on(user-types.id, users.type_id);
```
where users is an instance of SqlTable and users.id is an instance of SqlCol, user-types(SqlTable) and user-types.id(SqlCol) and so forth.

query is an instance of SqlQuery where I could add to to the where clause and create a new SqlQuery or add a join or even more items. 

like `new-query = query.select(user-types.name).left_join(address).on(address.user_id, users.id).select(address.line1)` adds the address table to the new query join on the fields and selecting the new fields

I want it to support all the SQL functions for data like MIN, MAX, sub-queries, allows for HAVING and GROUP BY, etc as well.


