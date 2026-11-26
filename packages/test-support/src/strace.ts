import { execa } from "execa";

/** Whether strace can trace a process here, as a traced run needs: on Linux, on `PATH`, let attach
 * by the host, which a sandbox forbidding ptrace does not, and the traced process isolated. */
export async function straceRuns(): Promise<boolean> {
  if (process.platform !== "linux") {
    return false;
  }
  const isolated = ["unshare", "--user", "--map-current-user", "--pid", "--fork", "--mount-proc", "node", "-e", ""];
  return (await execa("strace", ["-f", "-o", "/dev/null", ...isolated], { reject: false })).exitCode === 0;
}
