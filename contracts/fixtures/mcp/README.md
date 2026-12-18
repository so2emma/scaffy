# MCP Contract Test Fixtures

Sanitised, synthetic fixtures for verifying Scaffy MCP reads, cloud-to-generator projection, validation, code generation, proposals, workflow authoring, and multi-owner isolation.

No real credentials, private user projects, or generated archives are stored here.

| Fixture | Origin | Expected Result |
|---|---|---|
| `empty-project.json` | Synthetic baseline | Valid read; validation fails (`At least one entity must be designed`) |
| `id-only-entity.json` | Synthetic baseline | Valid read, validation passes, Spring Boot compiles |
| `normal-crud.json` | Synthetic baseline | Valid read, default CRUD generated when `workflowsJson` is null |
| `hotel-booking-saved.json` | Derived from built-in `hotel-booking` template | Numeric/BigDecimal/Enum/LocalDate fields, 10 entities, 10 relationships preserved |
| `cms-saved.json` | Derived from built-in `cms` template | `Page` entity naming, softDelete, 11 entities, 10 relationships preserved |
| `edited-spring-service.json` | Synthetic v5 envelope | Disabled operation and custom workflow nodes preserved in projection and Spring codegen |
| `deleted-service-sm-job.json` | Synthetic v5 envelope | Explicit empty/subset services list, shared state machine, and scheduled background job preserved |
| `legacy-workflow-array.json` | Synthetic v2–v4 array | Migrated on copy with warning; original bytes never mutated |
| `malformed-workflows.json` | Synthetic corrupt JSON | Schema read succeeds with `workflowsStatus=DAMAGED` warning; generation fails with `UNSUPPORTED_SNAPSHOT` unless `schemaOnly=true` |
| `non-spring-with-workflow.json` | Synthetic Express + v5 envelope | Capability warning emitted; generation requires explicit `schemaOnly=true` |
| `multi-owner-projects.json` | Synthetic two-owner fixture | Two owners with identical project name `"Orders API"` remain strictly isolated |
