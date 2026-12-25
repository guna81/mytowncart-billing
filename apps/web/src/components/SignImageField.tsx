// SPDX-License-Identifier: Apache-2.0
import { t } from "../i18n";
import { MAX_SIGN_IMAGE_BYTES, processLogoFile } from "../lib/shopLogo";

interface Props {
  label: string;
  value: string | null;
  testId: string;
  onChange(value: string | null): void;
  onError(message: string): void;
}

/** Upload, preview and remove one image (signature or seal). Saved with the settings form. */
export function SignImageField({ label, value, testId, onChange, onError }: Props) {
  const pick = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    if (!file) return;
    const result = await processLogoFile(file, MAX_SIGN_IMAGE_BYTES);
    input.value = "";
    if (result.ok) onChange(result.dataUrl ?? null);
    else if (result.error === "too_large") onError(t("settings.sign_too_large"));
    else if (result.error === "invalid_type") onError(t("settings.logo_invalid_type"));
    else onError(t("common.error", { message: "Failed to read image" }));
  };

  return (
    <div className="flex items-center gap-3">
      <div className="flex h-20 w-28 shrink-0 items-center justify-center overflow-hidden rounded-xl border-2 border-dashed border-gray-300 bg-white">
        {value ? (
          <img src={value} alt={label} className="h-full w-full object-contain p-1" data-testid={`${testId}-preview`} />
        ) : null}
      </div>
      <div className="space-y-1.5">
        <span className="block text-sm font-medium text-gray-800">{label}</span>
        <div className="flex flex-wrap gap-2">
          <label className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              data-testid={`${testId}-input`}
              onChange={(e) => void pick(e.target)}
            />
            {value ? t("settings.change_image") : t("settings.upload_image")}
          </label>
          {value ? (
            <button
              type="button"
              data-testid={`${testId}-remove`}
              onClick={() => onChange(null)}
              className="rounded-lg border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-100"
            >
              {t("settings.remove_image")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
