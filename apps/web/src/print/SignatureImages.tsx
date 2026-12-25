// SPDX-License-Identifier: Apache-2.0

/**
 * Seal and signature above the signatory line. Multiply blending hides a white
 * photo background and lets the two overlap like ink on paper.
 */
export function SignatureImages({ signature, seal }: { signature?: string | null; seal?: string | null }) {
  if (!signature && !seal) return null;
  return (
    <div className="flex h-20 items-center justify-center" data-testid="signature-images">
      {seal ? <img src={seal} alt="" className="max-h-20 max-w-[90px] object-contain mix-blend-multiply" /> : null}
      {signature ? (
        <img
          src={signature}
          alt=""
          className={`max-h-14 max-w-[140px] object-contain mix-blend-multiply ${seal ? "-ml-6" : ""}`}
        />
      ) : null}
    </div>
  );
}
