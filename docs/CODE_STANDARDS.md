# Code Standards

These are the basic rules for keeping the project readable for maintainers and contributors.

## Structure

- Keep files small and focused.
- Keep transport, persistence, pricing, and UI separate.
- Prefer named exports.
- Prefer explicit domain types over loose objects.
- Avoid circular dependencies between packages.

## TypeScript

- Use strict TypeScript for shared packages and backend code.
- Treat unknown API JSON as `unknown` until parsed or normalized.
- Keep category-specific logic behind rules or feature extractors.
- Avoid `any` unless the boundary is documented and contained.

## Configuration

- Tokens and connection strings must not be committed.
- Use `.env.example` to document required variables.
- Runtime config should come from environment variables or extension storage.

## Errors and Rate Limits

- API clients must respect `429` and cooldown until reset.
- Retry decisions should be explicit.
- Long-running jobs must checkpoint progress.
- Collectors must be resumable.

## Pricing

- Do not call a result "AI" unless a real model is involved.
- Every verdict must have human-readable reasons.
- Low confidence is better than fake precision.
- Prefer robust statistics and rules before opaque models.

## Documentation

- Every app must have a short README.
- Public endpoints must be documented in `docs/API.md`.
- Pricing behavior must be documented in `docs/PRICING_MODEL.md`.
