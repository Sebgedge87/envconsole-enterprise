# ADR 0001: One TypeScript build, with boundaries checked by a test

Date: 14 December 2026. Status: accepted.

## Context

Pack 1 planned npm workspaces (one package per platform service, connector and module). Workspaces add a build order, package links and a version per package before there is any code to separate.

## Decision

Start with one TypeScript build and the same folders the workspaces would have: `platform/`, `connectors/`, `modules/`, `apps/`. A test (`test/boundaries.test.ts`) reads every source file and fails when:

- platform code imports a connector or a module;
- a connector imports another connector or a module;
- a module imports another module.

## Consequences

- The rule pack 1 cares about (modules never call each other) is enforced from the first commit.
- Splitting into workspaces later is a move of folders plus `package.json` files; no imports change.
