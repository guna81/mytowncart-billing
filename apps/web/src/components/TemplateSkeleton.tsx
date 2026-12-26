// SPDX-License-Identifier: Apache-2.0
/** A tiny drawing of a document layout, shown on the template picker. */
import type { DocType } from "@mytowncart-billing/core";

const Bar = ({ w, dark }: { w: string; dark?: boolean }) => (
  <span className={`block h-[3px] rounded-full ${w} ${dark ? "bg-gray-700" : "bg-gray-300"}`} />
);
const Rule = () => <span className="block border-t border-dashed border-gray-400" />;
const Row = ({ w, dark }: { w: string; dark?: boolean }) => (
  <span className="flex justify-between gap-2">
    <Bar w={w} dark={dark} />
    <Bar w="w-3" dark={dark} />
  </span>
);

/** Thermal paper: receipts, the plain credit note and the payment slip. */
function Slip({ type, template }: { type: DocType; template: string }) {
  return (
    <span className="mx-auto flex h-full w-14 flex-col gap-[3px] border-x border-gray-200 bg-white px-1 py-1.5">
      <span className="mx-auto h-2 w-2 rounded-sm bg-gray-500" />
      <span className="mx-auto block"><Bar w="w-7" dark /></span>
      <span className="mx-auto block"><Bar w="w-9" /></span>
      <Rule />
      {type === "receipt" && template === "detailed" ? (
        [0, 1, 2].map((i) => (
          <span key={i} className="flex flex-col gap-[2px]">
            <Bar w="w-8" dark />
            <Row w="w-5" />
          </span>
        ))
      ) : type === "receipt" ? (
        [0, 1, 2, 3].map((i) => <Row key={i} w="w-7" />)
      ) : (
        <>
          <span className="mx-auto block"><Bar w="w-8" dark /></span>
          <Rule />
          <Bar w="w-10" />
          <Bar w="w-7" />
        </>
      )}
      <Rule />
      <Row w="w-4" dark />
    </span>
  );
}

/** A4 layouts. */
function Page({ type, template }: { type: DocType; template: string }) {
  const boxed = template === "grid" || (type === "creditNote" && template === "detailed");
  const classic = template === "classic";
  const modern = template === "modern";
  const money = type !== "challan" || template === "grid";
  const cell = boxed ? "border border-gray-500 -mt-px" : "border-b border-gray-200";
  return (
    <span className="mx-auto flex h-full w-20 flex-col gap-[3px] border border-gray-200 bg-white p-1.5">
      <span
        className={`flex items-start justify-between p-1 ${
          modern
            ? "rounded bg-slate-800"
            : classic
              ? "border-b border-gray-300"
              : boxed && type !== "challan" && type !== "creditNote"
                ? "border border-gray-500"
                : ""
        }`}
      >
        <span className="flex gap-1">
          <span className={`h-2.5 w-2.5 rounded-sm ${modern ? "bg-white" : "bg-gray-500"}`} />
          <span className="flex flex-col gap-[2px]"><Bar w="w-5" dark={!modern} /><Bar w="w-6" /></span>
        </span>
        <Bar w="w-4" dark={!modern} />
      </span>
      {type === "paymentReceipt" ? (
        <>
          <span className="border-y border-gray-400 py-[2px]"><span className="mx-auto block w-8"><Bar w="w-8" dark /></span></span>
          <Bar w="w-12" />
          <Bar w="w-10" />
          <span className="block h-[5px] w-9 rounded-full bg-gray-700" />
        </>
      ) : (
        <>
          {modern ? (
            <span className="grid grid-cols-2 gap-1">
              <span className="h-3 rounded border border-gray-200" />
              <span className="h-3 rounded border border-gray-200" />
            </span>
          ) : classic ? (
            <span className="h-3 rounded border border-gray-200 bg-gray-50" />
          ) : null}
          <span className="flex flex-col">
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className={`flex justify-between px-0.5 py-[2px] ${
                  classic && i === 0 ? "border-b-2 border-gray-700" : cell
                }`}
              >
                <Bar w="w-7" dark={i === 0} />
                <Bar w="w-3" dark={i === 0} />
              </span>
            ))}
          </span>
          {money ? (
            <span
              className={`ml-auto flex w-9 flex-col gap-[2px] p-[3px] ${
                modern
                  ? "rounded border border-gray-200"
                  : classic
                    ? "border-t border-gray-700"
                    : boxed
                      ? "border border-gray-500"
                      : ""
              }`}
            >
              <Row w="w-3" />
              <Row w="w-4" dark />
            </span>
          ) : null}
        </>
      )}
      <span className="mt-auto ml-auto block w-7 border-t border-gray-500" />
    </span>
  );
}

export function TemplateSkeleton({ type, template }: { type: DocType; template: string }) {
  const slip = type === "receipt" || template === "slip" || (type === "creditNote" && template === "simple");
  return (
    <span aria-hidden className="block h-28 w-full overflow-hidden rounded-md bg-gray-100 p-1.5" data-testid="template-skeleton">
      {slip ? <Slip type={type} template={template} /> : <Page type={type} template={template} />}
    </span>
  );
}
