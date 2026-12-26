import { useEffect, useRef, useState } from 'react';
import type { ViewBlock } from '../api.ts';
import { Copy, Icon, IconButton } from './bits.tsx';
import { bridge, errorText, size } from './bridge.ts';

/** Opened from the archive once it is about to be seen, so long sessions stay quick. */
function Picture({ session, agent, block, item, label }: { session: string; agent?: string; block: ViewBlock; item: number; label: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState('');
  const [large, setLarge] = useState(false);
  const spot = useRef<HTMLButtonElement>(null);
  const viewer = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let current = true;
    let address = '';
    const seen = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      seen.disconnect();
      bridge.call('attached', session, agent, block.line, block.part, item).then((f) => current && setSrc(address = URL.createObjectURL(new Blob([f.data as BlobPart], { type: f.type }))), (x) => current && setError(errorText(x)));
    }, { rootMargin: '300px' });
    if (spot.current) seen.observe(spot.current);
    return () => {
      current = false;
      seen.disconnect();
      URL.revokeObjectURL(address);
    };
  }, [session, agent, block.line, block.part, item]);
  useEffect(() => { if (large) viewer.current?.showModal(); }, [large]);
  if (error) return <p className="text-[12px] text-alert">{error}</p>;
  return (
    <>
      <button ref={spot} data-testid="picture" aria-label={`Open ${label}`} title="Open full size" disabled={!src} onClick={() => setLarge(true)}
        className="h-24 min-w-16 overflow-hidden rounded border border-line bg-raised hover:border-accent">
        {src && <img src={src} alt={label} className="h-full max-w-56 object-cover object-top" onError={() => setError('This image is damaged.')} />}
      </button>
      {large && (
        <dialog ref={viewer} aria-label={label} onClose={() => setLarge(false)} onClick={() => viewer.current?.close()}
          className="m-auto max-h-[94vh] max-w-[96vw] overflow-auto rounded-md bg-paper p-0 backdrop:bg-black/70">
          <img src={src} alt={label} className="max-h-[94vh] max-w-[96vw] object-contain" />
        </dialog>
      )}
    </>
  );
}

const MAX_SHOWN = 500_000;

/** A file added to a message. PDFs and text open here; anything can be saved. */
function File({ session, agent, block, file }: { session: string; agent?: string; block: ViewBlock; file: NonNullable<ViewBlock['files']>[number] }) {
  const [text, setText] = useState<string>();
  const [note, setNote] = useState('');
  const viewer = useRef<HTMLDialogElement>(null);
  const where = [session, agent, block.line, block.part, file.item] as const;
  const isPdf = file.type === 'application/pdf', isText = file.type.startsWith('text/');
  const run = async (work: () => Promise<unknown>) => {
    setNote('');
    await work().catch((e) => setNote(errorText(e)));
  };
  const open = () => run(async () => {
    if (isPdf) return bridge.openPdf(...where);
    if (isText) setText(new TextDecoder().decode((await bridge.call('attached', ...where)).data));
  });
  const save = () => run(async () => { if (await bridge.saveFile(...where)) setNote('Saved.'); });
  useEffect(() => { if (text !== undefined) viewer.current?.showModal(); }, [text]);
  return (
    <div data-testid="attachment" className="max-w-full">
      <div className="flex h-[26px] max-w-80 items-center rounded border border-line bg-paper text-[12px] font-normal">
        <button disabled={!isPdf && !isText} onClick={() => void open()} title={isPdf || isText ? `Open ${file.name}` : file.name} className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-l pr-1.5 pl-2 enabled:hover:bg-raised">
          <Icon name="files" className="size-3.5 shrink-0 text-accent" /><span className="min-w-0 truncate">{file.name}</span>
          <span className="shrink-0 text-[11px] text-soft">{file.size < 1000 ? `${file.size} bytes` : file.size < 1e6 ? `${Math.round(file.size / 1000)} KB` : size(file.size)}</span>
        </button>
        <button aria-label={`Save ${file.name}`} title="Save a copy…" onClick={() => void save()} className="grid h-full w-6 shrink-0 place-items-center rounded-r border-l border-line text-soft hover:bg-raised hover:text-ink"><Icon name="download" /></button>
      </div>
      {note && <p role="status" className="text-[11px] font-normal text-soft">{note}</p>}
      {text !== undefined && (
        <dialog ref={viewer} aria-label={file.name} onClose={() => setText(undefined)} onClick={(e) => { if (e.target === viewer.current) viewer.current?.close(); }}
          className="m-auto max-h-[86vh] w-[min(860px,94vw)] flex-col overflow-hidden rounded-md bg-paper p-0 font-normal text-ink backdrop:bg-black/70 open:flex">
          <header className="flex h-[30px] shrink-0 items-center gap-2 border-b border-line pr-1.5 pl-3 text-[12px]">
            <span className="min-w-0 flex-1 truncate font-medium">{file.name}</span><Copy text={() => text} />
            <IconButton icon="close" label="Close file" onClick={() => viewer.current?.close()} />
          </header>
          <pre className="min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-[12px] whitespace-pre-wrap select-text">{text.slice(0, MAX_SHOWN)}</pre>
          {text.length > MAX_SHOWN && <p className="border-t border-line px-3 py-1 text-[12px] text-soft">Only the first part is shown. Save a copy to get all of it.</p>}
        </dialog>
      )}
    </div>
  );
}

export function Attached({ blocks, session, agent }: { blocks: (ViewBlock | undefined)[]; session: string; agent?: string }) {
  const pictures = blocks.flatMap((block) => (block?.images ?? []).map(({ item }) => ({ block: block!, item })));
  const files = blocks.flatMap((block) => (block?.files ?? []).map((file) => ({ block: block!, file })));
  if (!pictures.length && !files.length) return null;
  return (
    <div className="flex flex-wrap items-end gap-1.5 py-1">
      {pictures.map(({ block, item }, i) => <Picture key={`${block.line}-${block.part}-${item}`} session={session} agent={agent} block={block} item={item} label={`Image ${i + 1}`} />)}
      {files.map(({ block, file }) => <File key={`${block.line}-${block.part}-${file.item}`} session={session} agent={agent} block={block} file={file} />)}
    </div>
  );
}
