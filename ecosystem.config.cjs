module.exports = {
  apps: [
    {
      name: "acp-code-review-seller",
      script: "node_modules/tsx/dist/cli.mjs",
      args: "seller.ts",
      cwd: __dirname,
      env: {
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      },
      max_restarts: 20,
      restart_delay: 5000,
      kill_timeout: 10000,
      watch: false,
    },
  ],
};
