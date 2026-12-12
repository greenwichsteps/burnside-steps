// Wired as vitest.config.ts's setupFiles, so every spec in this package runs under the
// guard in offline.ts. Kept apart from that file because a `beforeEach` at the top level of an
// imported module registers into the file that imports it: with the hook there, the guard's own spec
// would install the guard on itself and pass whether or not the config wired it up.
import { afterEach, beforeEach } from "vitest";
import { installOfflineGuard } from "./offline";

installOfflineGuard({ beforeEach, afterEach });
