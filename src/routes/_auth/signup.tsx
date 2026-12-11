import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_auth/signup")({
  validateSearch: (search: Record<string, unknown>) => ({
    invite: typeof search.invite === "string" ? search.invite : undefined,
  }),
  beforeLoad: ({ search }) => {
    throw redirect({
      to: "/login",
      search: search.invite ? { invite: search.invite } : {},
    });
  },
});
