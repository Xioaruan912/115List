import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { publicSettings } from "../../api/auth";
import { applyTouchIcon } from "../../lib/brand";
import { useProfiles } from "../../stores/profiles";
import { settings } from "../../api/admin";
import { ArrowLeftIcon, CaretDownIcon } from "@phosphor-icons/react";
import { Link, useLocation } from "wouter";
import { Sheet } from "../../components/Sheet";
import { NAMES } from "./settingNames";
import { Directory, SettingSearch, settingsEntries } from "./Directory";
import type { SettingItem } from "../../lib/types";
import { useSession } from "../../stores/session";
import { toast } from "../../stores/toast";
import { Field } from "./Form";
import { ErrorState } from "../../components/ErrorState";
import { SessionSettings } from "../../components/Devices";

const PlaybackSettings = lazy(() => import("./PosterSettings").then((m) => ({ default: m.PlaybackSettings })));
const ResourceSettings = lazy(() => import("./ResourceSettings").then((m) => ({ default: m.ResourceSettings })));
const PosterSettings = lazy(() => import("./PosterSettings"));
const AdultSettings = lazy(() => import("./AdultSettings"));

type Draft = Record<string, { value: string; original: string }>;
function Group({ group, draft, setDraft }: { group: number; draft: Draft; setDraft: (draft: Draft) => void }) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: ["settings", group], queryFn: () => settings.list([group]) });

  const mutationKey = ["save-settings", group];
  const mutation = useMutation({ mutationKey, mutationFn: (items: SettingItem[]) => settings.save(items), gcTime: 0, networkMode: "always" });
  const busy = useIsMutating({ mutationKey }) > 0;

  const items = useMemo(
    () => (query.data ?? []).filter((item) => item.flag !== 3).sort((a, b) => a.index - b.index),
    [query.data],
  );
  const [search, setSearch] = useState("");
  const term = items.length <= 8 ? "" : search.trim().toLowerCase();
  const visible = items.filter((item) => [item.key, NAMES[item.key]].join(" ").toLowerCase().includes(term));
  const changes = items.filter(
    (item) => item.flag !== 2 && Object.hasOwn(draft, item.key) && item.value !== draft[item.key].value,
  );
  const dirty = changes.length;
  const save = async (): Promise<void> => {
    if (busy) return;
    try {
      const changed: SettingItem[] = changes.map((item) => ({ ...item, ...draft[item.key] }));
      for (const item of changed) {
        if (item.type !== "number") continue;
        const n = Number(item.value);
        if (!/^-?\d+$/.test(item.value) || !Number.isSafeInteger(n) || (item.key === "default_page_size" && n < 1))
          throw new Error((NAMES[item.key] ?? item.key) + " 数值无效");
        if ((item.key.endsWith("_task_threads_num") || item.key === "multipart_chunk_size") && n < 1)
          throw new Error((NAMES[item.key] ?? item.key) + " 必须为正整数");
        if (/^max_(client|server)_(upload|download)_speed$/.test(item.key) && n === 0)
          throw new Error("限速不能为 0，请填写正整数或用 -1 表示不限速");
      }
      const me = useSession.getState().me;
      await mutation.mutateAsync(changed);
      if (useSession.getState().me !== me) return;
      client.setQueryData<SettingItem[]>(["settings", group], previous =>
        previous?.map(item => Object.hasOwn(draft, item.key) ? { ...item, value: draft[item.key].value } : item));
      setDraft({});
      toast.success("已保存设置", `${changed.length} 项`);
      await client.invalidateQueries({ queryKey: ["settings", group] });
      if (changed.some(item => item.flag === 0)) {
        try {
          const latest = await publicSettings();
          if (useSession.getState().me === me) {
            useSession.setState({ settings: latest });
            if (latest.site_title) document.title = latest.site_title;
            void applyTouchIcon(latest);
          }
        } catch (error) { toast.error("已保存，刷新站点设置失败", error); }
      }
    } catch (error) {
      toast.error("保存失败", error);
      await client.invalidateQueries({ queryKey: ["settings", group] });
    }
  };
  if (query.isPending)
    return (
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton h-16 rounded-xl" />
        ))}
      </div>
    );
  if (query.isError) return <ErrorState className="overflow-x-clip" error={query.error} onRetry={() => query.refetch()} />;
  return (
    <div>
      {items.length > 8 && (
        <div className="mb-4">
          <SettingSearch query={search} setQuery={setSearch} label="筛选当前设置" placeholder="筛选本页设置" />
        </div>
      )}
      <div className="manage-fields" inert={busy}>
        {visible.map((item) => (
          <div key={item.key}>
            <Field
              compact
              spec={{
                name: item.key,
                label: NAMES[item.key] ?? item.key.replaceAll("_", " "),
                type: item.type,
                options: item.options,
                help: item.help,
                readOnly: item.flag === 2,
              }}
              value={draft[item.key]?.value ?? item.value}
              onChange={(value) => {
                const next = { ...draft };
                if (String(value) === item.value) delete next[item.key];
                else next[item.key] = { value: String(value), original: draft[item.key]?.original ?? item.value };
                setDraft(next);
              }}
            />
          </div>
        ))}
        {!visible.length && (
          <p role="status" className="py-6 text-muted">
            {items.length ? "没有匹配的设置" : "这个分组没有设置项。"}
          </p>
        )}
      </div>
      <AnimatePresence>
        {dirty > 0 && (
          <motion.div
            className="glass sticky bottom-6 mt-8 flex items-center justify-between gap-4 rounded-2xl px-4 py-3 hairline"
            style={{ boxShadow: "var(--shadow-float)" }}
            initial={{ opacity: 0, y: 30, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 20 }}
            transition={{ duration: 0.16 }}
          >
            <span className="text-[13.5px]">{dirty} 项未保存</span>
            <div className="flex gap-2">
              <button className="btn btn-ghost" disabled={busy} onClick={() => setDraft({})}>
                还原
              </button>
              <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>
                保存
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function Settings() {
  const [location] = useLocation();
  const entry = settingsEntries.find((e) => e.path === location.split("/")[3]);
  const [chooser, setChooser] = useState(false);
  // Account-scoped, in-memory only. Session changes clear the query client.
  const client = useQueryClient();
  const key = ["manage-drafts", useSession(s => s.me?.id), useProfiles(s => s.activeId)];
  type Drafts = Record<number, Draft>;
  const { data: drafts } = useQuery<Drafts>({ queryKey: key, initialData: {}, enabled: false, gcTime: 30 * 60_000 });
  const dirty = Object.values(drafts).some((d) => Object.keys(d).length > 0);
  useEffect(() => {
    setChooser(false);
  }, [location]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  if (!entry) return <Directory drafts={drafts} />;
  const { id, label } = entry;
  return (
    <>
      <div className="manage-setting-head mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/@manage/settings" aria-label="返回全部设置" className="btn btn-line size-11 p-0">
            <ArrowLeftIcon size={20} />
          </Link>
          <h2 className="text-[23px] font-semibold tracking-tight">{label}</h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          aria-label="切换分类"
          aria-haspopup="dialog"
          aria-expanded={chooser}
          onClick={() => setChooser(true)}
        >
          <span className="max-[374px]:hidden">切换分类</span>
          <CaretDownIcon size={15} />
        </button>
      </div>
      <Sheet open={chooser} onClose={() => setChooser(false)} title="全部设置" width={540}>
        <Directory compact drafts={drafts} active={id} onChoose={() => setChooser(false)} />
      </Sheet>
      <Suspense fallback={<div className="skeleton h-32 rounded-2xl" role="status" aria-label="正在加载设置" />}>
        <div key={id} className="manage-settings">
          {id === 100 ? (
            <PosterSettings />
          ) : id === 102 ? (
            <AdultSettings />
          ) : id === 101 ? (
            <SessionSettings />
          ) : id === 103 ? (
            <PlaybackSettings />
          ) : id === 104 ? (
            <ResourceSettings key={JSON.stringify(key)} />
          ) : (
            <Group
              group={id}
              draft={drafts[id] ?? {}}
              setDraft={(draft) => client.setQueryData<Drafts>(key, previous => {
                const next = { ...previous };
                if (Object.keys(draft).length) next[id] = draft;
                else if (previous?.[id] === drafts[id]) delete next[id];
                return next;
              })}
            />
          )}
        </div>
      </Suspense>
    </>
  );
}
