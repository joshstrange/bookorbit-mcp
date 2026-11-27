# Active custom metadata fields

### `GET /api/v1/custom-metadata/fields/active`

MCP tool: `list_custom_metadata_fields()`, returning `{ count, fields }`. The HTTP endpoint returns the active field summaries available to the authenticated user; this is a read endpoint, not custom-field administration.

Each summary includes `id`, `label`, `type`, `displayOrder`, nullable `archivedAt`, and `enabledLibraryIds`. Types are `text`, `url`, `number`, `date`, and `boolean`. Summaries omit administration attributes such as usage counts and timestamps. Library enablement indicates where a field is usable.

Use the numeric ID as `custom:<id>` in `query_books` filters and sorts. Choose operators appropriate to the field type: for example, `contains` for text, `gte` for a number, or `isTrue` for a boolean. Values on `get_book` carry field IDs and typed values independently of this field catalog.

Verified against [custom metadata types](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/packages/types/src/custom-metadata.ts) and [controller](https://raw.githubusercontent.com/bookorbit/bookorbit/v3.10.0/server/src/modules/custom-metadata/custom-metadata.controller.ts).
