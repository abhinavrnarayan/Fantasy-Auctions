import { FlatCompat } from "@eslint/eslintrc";

// eslint-config-next 15 still ships the old config format.
const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

const config = [
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts", "worker/**"] },
  ...compat.extends("next/core-web-vitals"),
  // Registered (no rules added) so existing eslint-disable comments resolve.
  ...compat.plugins("@typescript-eslint"),
];

export default config;
