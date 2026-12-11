import { Outlet, createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_auth")({
  head: () => ({
    meta: [
      { name: "robots", content: "noindex, nofollow, noarchive" },
      { name: "googlebot", content: "noindex, nofollow, noimageindex" },
    ],
  }),
  component: AuthLayout,
});

function AuthLayout() {
  return <Outlet />;
}
