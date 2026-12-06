import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  optimizeDeps: { exclude: ["@mtcute/wasm"] },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "telegram-writer", test: /@mtcute\/core\/tl\/binary\/writer\.js$/ },
            { name: "telegram-reader", test: /@mtcute\/core\/tl\/(?:binary|compat)\/reader\.js$/ },
            { name: "telegram-methods", test: /@mtcute\/core\/highlevel\/methods\// },
            { name: "telegram-client", test: /node_modules/ },
          ],
        },
      },
    },
  },
});
