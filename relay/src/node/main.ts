import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { buildServerConfig } from "./env";
import { createRelayServer } from "./server";
import { startFsSweeper } from "./sweep";
import { startLinearKeepAlive } from "./keep-alive";
import { installShutdown } from "./shutdown";

const publicDir = fileURLToPath(new URL("../public", import.meta.url));
const { env, port, publicBaseUrl, retentionDays, dataDir, trustedProxies } = buildServerConfig(process.env);
const server = createRelayServer(env, { publicBaseUrl, publicDir, iconOverride: join(dataDir, "favicon.svg"), trustedProxies });

server.listen(port, () => {
  console.log(`Burnside Steps relay listening on ${publicBaseUrl} (port ${port})`);
});

let stopSweeper: (() => void) | undefined;
if (retentionDays > 0) {
  stopSweeper = startFsSweeper(env, retentionDays);
  console.log(`Screenshot retention enabled: deleting shots older than ${retentionDays} days`);
}

const stopKeepAlive = startLinearKeepAlive(env);

installShutdown({ server, stopSweeper, stopKeepAlive });
