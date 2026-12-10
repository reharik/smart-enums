# `@enumMeta` metadata

GraphQL descriptions can populate the `display` field, but they're a single string. When you want richer per-value metadata — short labels, sort order, arbitrary key-value props — use the `@enumMeta` directive with the [enum-definition plugin](/graphql/codegen-enums).

## Setup

Define the directive and its input type in your schema:

```graphql
scalar EnumMetaValue

input EnumMetaProp {
  name: String!
  value: EnumMetaValue!
}

directive @enumMeta(
  display: String
  shortDisplay: String
  description: String
  sortOrder: Int
  props: [EnumMetaProp!]
) on ENUM_VALUE
```

## Usage

```graphql
enum ClaimStatus {
  OPEN @enumMeta(display: "Open", sortOrder: 1)
  IN_REVIEW
    @enumMeta(
      display: "In Review"
      shortDisplay: "Review"
      description: "Waiting for adjudication"
      sortOrder: 2
    )
  CLOSED @enumMeta(display: "Closed", sortOrder: 3)
}
```

## Field resolution order

Each field resolves with these fallbacks:

| Field | Priority |
| --- | --- |
| `display` | `@enumMeta(display:)` → GraphQL value description → derived from key (`IN_REVIEW` → `In Review`) |
| `description` | `@enumMeta(description:)` → GraphQL value description → omitted |
| `shortDisplay` | `@enumMeta(shortDisplay:)` → omitted |
| `sortOrder` | `@enumMeta(sortOrder:)` → omitted |

## Custom key-value props

Attach arbitrary properties to members:

```graphql
enum AlbumSortBy {
  CREATED_AT @enumMeta(props: [{ name: "column", value: "created_at" }])
  TITLE @enumMeta(props: [{ name: "column", value: "title" }])
}
```

generates:

```typescript
const albumSortByInput = {
  createdAt: { column: 'created_at' },
  title: { column: 'title' },
} as const;
```

A prop `value` can be a string, boolean, int or float literal. Strings are emitted quoted. Booleans and numbers are emitted bare, so each member gets the literal type (`true`, `2`), not `'true'`:

```graphql
enum FeatureFlag {
  ON @enumMeta(props: [{ name: "enabled", value: true }, { name: "weight", value: 2 }])
  OFF @enumMeta(props: [{ name: "enabled", value: false }, { name: "weight", value: 0.5 }])
}
```

```typescript
const featureFlagInput = {
  on: { enabled: true, weight: 2 },
  off: { enabled: false, weight: 0.5 },
} as const;

FeatureFlag.on.enabled; // type: true
```

Any other value (`null`, a list, an object or an enum value) fails codegen with an error naming the enum, the member and the prop. So do an entry with no `name` or `value` and an Int outside JavaScript's safe-integer range.

### Why `value` is a custom scalar

GraphQL does not type-check directive arguments in SDL. `buildSchema` and graphql-codegen accept `value: true` even when `value` is declared `String!`. The plugin would generate the right output either way, but `String!` would describe the schema wrongly to anyone reading it and to tools that do check. `scalar EnumMetaValue` says what is accepted and adds nothing else to your API: the scalar only appears in the directive's input type. If you emit TypeScript types with the `typescript` plugin, map it so it isn't `any`:

```yaml
config:
  scalars:
    EnumMetaValue: string | number | boolean
```

Schemas that still declare `value: String!` and use only string values keep working, and their output is unchanged.

When `@enumMeta` supplies **only** `props` (no `display`, `shortDisplay`, `description`, or `sortOrder`), the plugin does not emit a derived `display` field — even when `emitDescriptionsAsDisplay` is `true`.

Prop names that aren't valid JS identifiers use computed keys (e.g. `["weird-key"]: 'value'`). Duplicate prop names and reserved names (`key`, `value`, `display`, `deprecated`, `index`, …) are rejected at codegen time.

## Caution: schema pipelines strip directives

`@enumMeta` directives are read from the schema **AST**. If your pipeline calls `printSchema()` anywhere — which strips custom directives from enum values — the metadata is silently lost.

If you use `@graphql-codegen/schema-ast` to emit a `.graphql` file other packages consume, enable `includeDirectives: true`:

```yaml
generates:
  ./schema.graphql:
    plugins:
      - schema-ast
    config:
      includeDirectives: true
```

Without this, `@enumMeta` directives are dropped from the output file and downstream codegen never sees them.
