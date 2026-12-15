import { afterEach, beforeEach, expect, it } from "vitest";
import { forgetPasswords, rememberPassword } from "../hooks/useDir";
import { useProfiles } from "../stores/profiles";
import { useSession } from "../stores/session";
import { queryClient } from "./query";
import { maySaveTransferReceipt, transferReceiptScope } from "./transferReceiptScope";

beforeEach(() => {
  useSession.setState({ status: "ready", me: {
    id: 1, username: "one", role: 2, base_path: "/hidden-root", permission: 0, disabled: false, otp: false,
  } });
  useProfiles.setState({ activeId: "", items: [], loaded: true, loadFailed: false, activeLocked: false, ownerHasPin: false });
});
afterEach(() => { queryClient.clear(); forgetPasswords(); });

it("does not save a primary-account receipt before policy is known or for a password-protected location", () => {
  expect(maySaveTransferReceipt("/source", "/to", ["a"])).toBe(false);
  queryClient.setQueryData(["adult-status"], { enabled: true, paths: "not a known path list" });
  expect(maySaveTransferReceipt("/source", "/to", ["a"])).toBe(false);
  queryClient.setQueryData(["adult-status"], { enabled: false });
  expect(maySaveTransferReceipt("/source", "/to", ["a"])).toBe(true);
  rememberPassword("/source", "must not be stored");
  expect(maySaveTransferReceipt("/source", "/to", ["a"])).toBe(false);
});

it("excludes PIN-protected owners, members and guests, and scopes eligible profiles separately", () => {
  const owner = transferReceiptScope();
  expect(owner).toMatch(/^[\da-f]{64}$/);
  useProfiles.setState({ ownerHasPin: true });
  expect(transferReceiptScope()).toBeNull();
  useProfiles.setState({ activeId: "member", items: [{
    id: "member", name: "member", color: "lime", icon: "user", has_pin: true, created_at: 0,
  }] });
  expect(transferReceiptScope()).toBeNull();
  useProfiles.setState(state => ({ items: state.items.map(item => ({ ...item, has_pin: false })) }));
  expect(transferReceiptScope()).not.toBe(owner);
  useSession.setState(state => ({ me: state.me && { ...state.me, role: 1 } }));
  expect(transferReceiptScope()).toBeNull();
});
