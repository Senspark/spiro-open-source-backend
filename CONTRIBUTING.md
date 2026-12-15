# Contributing to Spiro Server

Thank you for contributing! Please follow the codebase conventions below so pull requests stay consistent and easy to review.

## Code Architecture & Conventions

- **Dependency Injection**: All services are instantiated once in `src/services/ServicesInitializer.ts` and passed via the `Services` object. Do not construct services ad hoc inside handlers.
- **Error Handling (`neverthrow`)**: Service and repository methods must return `Promise<Result<T, ApiError>>` rather than throwing exceptions. Use the subclasses in `src/types/Errors.ts` (`DatabaseError`, `InputValidationError`, `DataNotFoundError`, `ServerError`).
- **Repository Pattern**:
  - Repositories (`src/services/impl/repo/`) accept an `ILogger` in their constructor, never a database pool directly.
  - Every query method accepts `executor: IQueryExecutor` so callers can pass either `databaseManager` or a transaction client from `executeInTransaction`.
- **HTTP Responses**: Always use the response helpers on `res` (`res.sendSuccess`, `res.sendApiError`, `res.sendClientError`, `res.sendServerError`, `res.sendForbiddenError`, `res.sendKick`, `res.sendForceLogin`) to keep the `{ data }` / `{ error }` envelope consistent.

## Development Workflow

1. Run typechecking and unit tests before opening a PR:
   ```bash
   npx tsc --noEmit
   npm run build
   npm run test:unit -- --run
   ```
2. Do not commit `.env`, service account JSON keys, `.p8` keys, or copyrighted audio assets.
3. Update relevant documentation in `docs/` when adding or modifying API endpoints.
