// The money helpers now live in the shared @gnomecorp/money package.
// This shim keeps the `@/lib/money` import path stable across the app.
export * from "@gnomecorp/money";
