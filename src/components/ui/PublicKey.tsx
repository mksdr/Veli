import { useEffect, useState } from "react";
import { Button, Stack, Typography } from "@mui/material";
import sodium from "libsodium-wrappers-sumo";
import { getTranslations as t } from "../../../locales";
import { publicBytesFromText } from "../../utils/pqcKeys";
import { downloadBlob } from "../../utils/downloadBlob";
import CopyButton from "./CopyButton";

export function Fingerprint({ value }: { value: string }) {
  const [fingerprint, setFingerprint] = useState("");
  useEffect(() => {
    let active = true;
    void sodium.ready.then(() => {
      if (!active) return;
      try {
        const bytes = publicBytesFromText(sodium, value);
        const digest = sodium.crypto_generichash(32, bytes, null);
        setFingerprint(sodium.to_hex(digest).match(/.{8}/g)?.join(" ") ?? "");
      } catch {
        setFingerprint("");
      }
    });
    return () => { active = false; };
  }, [value]);
  return fingerprint ? <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
    {t("verify_fingerprint")} <code>{fingerprint}</code>
  </Typography> : null;
}

export default function PublicKeyExport({ value, onDownload }: { value: string; onDownload?: () => void }) {
  const download = () => {
    downloadBlob(new Blob([value], { type: "text/plain" }), "veli1.public");
    onDownload?.();
  };
  return <>
    <Fingerprint key={value} value={value} />
    <Stack direction={{ xs: "column", sm: "row" }} spacing={1}>
      <Button variant="outlined" onClick={download}>
        {t("download_public_key")}
      </Button>
      <CopyButton value={value} label={t("copy_public_key")} success={t("public_key_copied")} />
    </Stack>
  </>;
}
