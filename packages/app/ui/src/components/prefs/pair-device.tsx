/**
 * Pair a device (DESIGN-UI.md → Settings, "Devices"): a one-use code, as a QR
 * code to point a phone at and as text to type. The QR code is this page's
 * own address with the code after its `#`, which every camera opens; there
 * the page offers the kb app the same code. The `#` is never sent to a
 * server, and nothing pairs until the person says so in the app.
 */
import { CheckIcon, CopyIcon } from "@phosphor-icons/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { encode } from "uqr";
import {
  Dialog,
  type GraphRead,
  IconButton,
  copyText,
  replacePath,
  subscribePath,
  toast,
  useNothingHovers,
  wordsOf,
} from "@kb/ui-sdk";
import { type PairingCode, issuePairingCode } from "@/actions/devices";
import { devicesOf } from "@/lib/capture-devices";
import { settingsPath } from "@/lib/settings-parts";
import { PRIMARY_BUTTON } from "./extension-actions";

const CODE_IN_HASH = /^#pair=([a-f0-9]{32})$/;
const readHash = (): string => window.location.hash;

/** The code this page was opened with: a phone that followed the QR code. */
const useCodeInAddress = (): string | undefined =>
  CODE_IN_HASH.exec(useSyncExternalStore(subscribePath, readHash, () => ""))?.[1];

/** The kb app's own link, which opens its pairing form filled in. */
const appLink = (origin: string, code: string): string =>
  `kb://pair?url=${encodeURIComponent(origin)}&code=${code}`;

/** The button, and the dialog of the code it issues or the page was opened with. */
export function PairDevice({ graph }: { readonly graph: GraphRead }) {
  const followed = useCodeInAddress();
  const [issued, setIssued] = useState<PairingCode | null>(null);
  const [asking, setAsking] = useState(false);
  const paired = devicesOf(graph).find((device) => device.id === issued?.deviceId);
  const issue = () => {
    setAsking(true);
    issuePairingCode()
      .then(setIssued)
      .finally(() => setAsking(false))
      .catch((error: unknown) => toast(wordsOf(error)));
  };
  const code = issued?.code ?? followed;
  return (
    <>
      <button type="button" className={PRIMARY_BUTTON} disabled={asking} onClick={issue}>
        Pair a device
      </button>
      {code === undefined ? null : (
        <PairDialog
          key={code}
          code={code}
          expiresAt={issued?.expiresAt}
          paired={paired?.text}
          issue={issue}
          onClose={() => {
            setIssued(null);
            if (followed !== undefined) replacePath(settingsPath("devices"));
          }}
        />
      )}
    </>
  );
}

/** Whether `iso` has passed, followed until it does. */
function usePassed(iso: string | undefined): boolean {
  const at = iso === undefined ? Infinity : Date.parse(iso);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer =
      at === Infinity ? undefined : setTimeout(() => setNow(at), Math.max(0, at - Date.now()));
    return () => clearTimeout(timer);
  }, [at]);
  return now >= at;
}

function PairDialog({
  code,
  expiresAt,
  paired,
  issue,
  onClose,
}: {
  readonly code: string;
  readonly expiresAt: string | undefined;
  /** The name of the device the code let in, once it has. */
  readonly paired: string | undefined;
  readonly issue: () => void;
  readonly onClose: () => void;
}) {
  const { origin, protocol } = window.location;
  const onPhone = useNothingHovers();
  const passed = usePassed(expiresAt);
  return (
    <Dialog title="Pair a device" onClose={onClose} testId="pair-device" className="sm:max-w-sm">
      {paired !== undefined ? (
        <p role="status" className="flex items-center justify-center gap-2 py-6 text-ui">
          <CheckIcon size={16} weight="bold" aria-hidden />
          {paired} is paired
        </p>
      ) : passed ? (
        <div className="flex flex-col items-center gap-3 py-6 text-ui text-muted-foreground">
          This code has expired.
          <button type="button" className={PRIMARY_BUTTON} onClick={issue}>
            New code
          </button>
        </div>
      ) : (
        <>
          {protocol === "https:" ? null : (
            <p role="note" className="rounded-md bg-warning/10 px-3 py-2 text-label text-warning">
              The phone app needs an https address. Open this kb at one and pair from there.
            </p>
          )}
          {onPhone ? (
            <a className={`${PRIMARY_BUTTON} justify-center py-2`} href={appLink(origin, code)}>
              Open in the kb app
            </a>
          ) : (
            <QrCode text={`${origin}${settingsPath("devices", `pair=${code}`)}`} />
          )}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-meta">
            <Line term="Address" text={origin} />
            <Line term="Code" text={code} />
          </dl>
          {expiresAt === undefined ? null : (
            <p className="text-meta text-muted-foreground">
              Works once, until{" "}
              {new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
            </p>
          )}
        </>
      )}
    </Dialog>
  );
}

function Line({ term, text }: { readonly term: string; readonly text: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{term}</dt>
      <dd className="m-0 font-mono wrap-anywhere text-foreground select-all">{text}</dd>
      <IconButton
        label={`Copy ${term.toLowerCase()}`}
        icon={CopyIcon}
        onClick={() => void copyText(text, term)}
      />
    </>
  );
}

/** `text` as a QR code, one path: dark on white in every look, since a camera reads it. */
function QrCode({ text }: { readonly text: string }) {
  const { data, size } = encode(text, { border: 2 });
  const dark = data
    .flatMap((row, y) => row.map((on, x) => (on ? `M${x} ${y}h1v1h-1z` : "")))
    .join("");
  return (
    <svg
      role="img"
      aria-label="QR code"
      data-qr={text}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="mx-auto block w-56 max-w-full rounded-md forced-color-adjust-none"
    >
      <rect width={size} height={size} fill="white" />
      <path d={dark} fill="black" />
    </svg>
  );
}
