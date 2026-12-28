import { QueryClient } from "@tanstack/react-query";
import { expect, it } from "vitest";
import { useProfiles } from "../../stores/profiles";
import { useSession } from "../../stores/session";
import { beginListWrite, profileListKey } from "./profileLists";

for (const name of ["watchlist", "library-lists"] as const) {
  it(name + " discards late profile and account responses, even after returning to the original profile", async () => {
    const client = new QueryClient();
    const original = useProfiles.getState().activeId;
    const user = useSession.getState().me?.id;
    const key = profileListKey(name, user, "a");
    const sibling = profileListKey(name, user, "b");
    try {
      useProfiles.setState({ activeId: "a" });
      client.setQueryData(key, "a");
      client.setQueryData(sibling, "b");
      client.setQueryData([name], "legacy");
      const write = beginListWrite(client, key);
      expect(write("updated")).toBe(true);
      expect(client.getQueryData(key)).toBe("updated");
      expect(client.getQueryData(sibling)).toBe("b");
      expect(client.getQueryData([name])).toBe("legacy");
      const foreign = profileListKey(name, 9999, "a");
      client.setQueryData(foreign, "other");
      expect(beginListWrite(client, foreign)("wrong user")).toBe(false);
      const pending = Promise.resolve("late").then(beginListWrite(client, key));
      useProfiles.setState({ activeId: "b" });
      expect(await pending).toBe(false);
      expect(client.getQueryData(key)).toBe("updated");
      client.clear();
      client.setQueryData(sibling, "new B");
      expect(write("late")).toBe(false);
      expect(client.getQueryData(sibling)).toBe("new B");
      expect(client.getQueryData(key)).toBeUndefined();
      useProfiles.setState({ activeId: "a" });
      client.setQueryData(key, "fresh A");
      expect(write("late")).toBe(false);
      expect(client.getQueryData(key)).toBe("fresh A");
    } finally {
      useProfiles.setState({ activeId: original });
      client.clear();
    }
  });
}
