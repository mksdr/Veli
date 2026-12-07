import { useEffect, useId, useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { useRouter } from "next/router";
import { Alert, AlertTitle, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Divider, IconButton, InputAdornment, MenuItem, Paper, Select, Stack, TextField, Tooltip, Typography, type SelectChangeEvent } from "@mui/material";
import type { DropzoneRootProps } from "react-dropzone";
import DescriptionOutlined from "@mui/icons-material/DescriptionOutlined";
import CheckCircleOutline from "@mui/icons-material/CheckCircleOutline";
import DeleteOutline from "@mui/icons-material/DeleteOutline";
import InfoOutlined from "@mui/icons-material/InfoOutlined";
import Visibility from "@mui/icons-material/Visibility";
import VisibilityOff from "@mui/icons-material/VisibilityOff";
import ArrowForward from "@mui/icons-material/ArrowForward";
import DownloadOutlined from "@mui/icons-material/DownloadOutlined";
import { getTranslations as t } from "../../locales";
import { formatBytes } from "../helpers/formatBytes";
import { getPasswordStrengthLabel } from "../utils/passwordStrengthCheck";
import { useWorkflowStatus } from "./WorkflowContext";
import FileInfoDialog from "./FileInfoDialog";
import KeyPairGeneration from "./KeyPairGeneration";
import CopyButton from "./ui/CopyButton";
import KeyFields from "./ui/KeyFields";

export type EncryptionMethod = "secretKey" | "publicKey";
export type PasswordGenerationKind = "random" | "words";

export interface FileWorkflowProps {
  direction: "encrypt" | "decrypt";
  active?: boolean;
  step: number;
  done: boolean;
  buffered?: boolean;
  files?: File[];
  onFiles: (files: File[]) => void;
  onRemove: (index: number) => void;
  onFileContinue: () => void;
  method: EncryptionMethod;
  onMethod?: (method: EncryptionMethod) => void;
  password?: string;
  onPassword: (password: string) => void;
  onGenerate?: (kind: PasswordGenerationKind) => Promise<void>;
  publicKey?: string;
  privateKey?: string;
  onPublicKey: (key: string) => void;
  onPrivateKey: (key: string) => void;
  passwordError?: boolean;
  publicKeyError?: boolean;
  privateKeyError?: boolean;
  keysError?: string | null;
  fileError?: string | null;
  operationError?: boolean;
  errorFile?: string | null;
  checking?: boolean;
  testing?: boolean;
  processing?: boolean;
  currentFile?: number;
  onCredentialContinue: () => void;
  onExecute?: () => void | Promise<void>;
  onDownload?: () => void;
  onReset: () => void;
  onBack: () => void;
  onCancel?: () => void;
  rootProps?: DropzoneRootProps;
  isDragActive?: boolean;
  publicKeyNotice?: boolean;
  shareableLink?: string;
  onCreateLink?: () => Promise<void>;
}

// The processing adapters own cryptography; this view owns presentation only.
export default function FileWorkflow({ direction, active, step, done, buffered = false, files = [], onFiles, onRemove,
  onFileContinue, method, onMethod, password, onPassword, onGenerate, publicKey, privateKey, onPublicKey, onPrivateKey,
  passwordError, publicKeyError, privateKeyError, keysError, fileError, operationError, errorFile,
  checking = false, testing = false, processing = false, currentFile = 0,
  onCredentialContinue, onExecute, onDownload, onReset, onBack, onCancel,
  rootProps, isDragActive, publicKeyNotice, shareableLink, onCreateLink }: FileWorkflowProps) {
  const encrypt = direction === "encrypt";
  const usesPublicKeys = method === "publicKey";
  const [visible, setVisible] = useState(false);
  const [generation, setGeneration] = useState<PasswordGenerationKind>("random");
  const [generating, setGenerating] = useState(false);
  const [generateError, setGenerateError] = useState(false);
  const [selectedInfo, setSelectedInfo] = useState<File | null>(null);
  const [downloadRequested, setDownloadRequested] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [linkError, setLinkError] = useState(false);
  const [linkPending, setLinkPending] = useState(false);
  const [choosingFile, setChoosingFile] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const operationAlert = useRef<HTMLDivElement>(null);
  const cancelDialogId = useId();
  const busy = checking || testing || processing || generating || linkPending;
  const { publicKey: queryKey } = useRouter().query;
  const invitationKey = Array.isArray(queryKey) ? queryKey[0] : queryKey;
  const enteredPublicKey = !!publicKey && (!publicKeyNotice || publicKey !== invitationKey);
  const hasDraft = choosingFile || isDragActive || files.length > 0 || !!password || !!privateKey || enteredPublicKey;
  useWorkflowStatus(direction, busy, hasDraft);
  useEffect(() => {
    const input = fileInput.current;
    if (!buffered || !input) return;
    const cancel = () => setChoosingFile(false);
    input.addEventListener("cancel", cancel);
    return () => input.removeEventListener("cancel", cancel);
  }, [buffered, step, done]);
  useEffect(() => {
    if (active && (step > 0 || done)) heading.current?.focus();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Reset sensitive visibility and download UI when the externally controlled workflow step changes.
    setVisible(false);
    setDownloadRequested(false);
  }, [active, step, done]);
  useEffect(() => {
    if (!active) return;
    if (passwordError) passwordInput.current?.focus();
    else if (operationError || keysError || fileError) operationAlert.current?.focus();
  }, [active, passwordError, operationError, keysError, fileError]);

  const openFilePicker = () => {
    const input = fileInput.current;
    if (!input) return;
    if (buffered && "oncancel" in input) setChoosingFile(true);
    input.click();
  };

  const handleFileSelection = (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    if (input.files) onFiles(Array.from(input.files));
    input.value = "";
    setChoosingFile(false);
  };

  const handleGenerationChange = (event: SelectChangeEvent<PasswordGenerationKind>) => {
    const { value } = event.target;
    if (value === "random" || value === "words") setGeneration(value);
  };

  const generatePassword = async () => {
    setGenerating(true);
    setGenerateError(false);
    try {
      if (!onGenerate) throw new Error("Missing password generator");
      await onGenerate(generation);
    } catch {
      setGenerateError(true);
    } finally {
      setGenerating(false);
    }
  };

  const createShareableLink = async () => {
    setLinkPending(true);
    setLinkError(false);
    try {
      if (!onCreateLink) throw new Error("Missing shareable link handler");
      await onCreateLink();
    } catch {
      setLinkError(true);
    } finally {
      setLinkPending(false);
    }
  };

  let title = t(encrypt ? "review_enc_title" : "review_dec_title");
  let description = t(encrypt ? "password_explanation" : "decrypt_hint");
  if (usesPublicKeys) description = t("keys_explanation");
  if (done) {
    title = t(encrypt ? "result_enc_title" : "result_dec_title");
    description = t(buffered ? "result_buffered" : "result_streamed");
  } else if (step === 0) {
    title = t(encrypt ? "select_enc_title" : "select_dec_title");
    description = t("select_description");
  } else if (step === 1) {
    title = usesPublicKeys
      ? t(encrypt ? "enter_keys_enc" : "enter_keys_dec")
      : t(encrypt ? "enter_password_enc" : "enter_password_dec");
  } else if (step === 2) {
    description = t("review_description");
  }

  const currentStep = done ? 3 : processing ? 2 : step;
  let status = t(encrypt ? "processing_enc" : "processing_dec");
  if (generating) status = t("make_password");
  else if (linkPending) status = t("create_shareable_link");
  else if (checking) status = t("checking_file");
  else if (testing) status = t(usesPublicKeys ? "testing_keys" : "testing_password");

  const errorMessage = operationError ? t("file_processing_error") : fileError || keysError;
  let credentialLabel = t(usesPublicKeys ? "check_keys" : "check_password");
  if (encrypt) credentialLabel = t("prepare_encryption");
  else if (buffered) credentialLabel = t("decrypt_action");

  const executeLabel = buffered
    ? t(encrypt ? "encrypt_action" : "decrypt_action")
    : t(encrypt ? "encrypt_download" : "decrypt_download");
  const filePickerLabel = files.length > 0
    ? t(buffered ? "change_file" : "add_files")
    : t(buffered ? "browse_file" : "browse_files");
  const hasCredentials = usesPublicKeys ? !!publicKey && !!privateKey : !!password;

  const renderFileRows = (editable: boolean) => <Stack spacing={1}>
    {files.map((file, index) => <Box key={`${file.name}-${file.size}-${index}`} sx={{ display: "flex", alignItems: "center", gap: 1, p: 1.5, borderRadius: 2, bgcolor: "action.hover", minWidth: 0 }}>
      <DescriptionOutlined color="action" sx={{ flexShrink: 0 }} />
      <Box sx={{ flex: 1, minWidth: 0 }}><Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: "anywhere" }}>{file.name}</Typography>
        <Typography variant="caption" color="text.secondary">{formatBytes(file.size)}</Typography></Box>
      <Tooltip title={t("file_details")}><IconButton disabled={busy} aria-label={`${t("file_details")}: ${file.name}`} onClick={() => setSelectedInfo(file)}><InfoOutlined /></IconButton></Tooltip>
      {editable && <Tooltip title={t("remove_file")}><IconButton disabled={busy} aria-label={`${t("remove_file")}: ${file.name}`} onClick={() => onRemove(index)}><DeleteOutline /></IconButton></Tooltip>}
    </Box>)}
  </Stack>;
  const renderPrimaryButton = (label: string, action?: () => void | Promise<void>, disabled?: boolean, icon: ReactNode = <ArrowForward />) => <Button size="large" fullWidth variant="contained" disabled={disabled || busy} onClick={action} endIcon={icon}>{label}</Button>;
  const renderStepActions = (label: string, action?: () => void | Promise<void>, disabled?: boolean) => <Stack direction="row" spacing={1} sx={{ pt: 1 }}>
    <Button onClick={onBack} disabled={busy} sx={{ flexShrink: 0, minWidth: 72, whiteSpace: "nowrap" }}>{t("back")}</Button>
    {renderPrimaryButton(label, action, disabled)}
  </Stack>;

  return <Box {...rootProps} sx={{ minWidth: 0 }}>
    <Box component="ol" aria-label={t("step_result")} sx={{ m: 0, mb: 3, p: 0, display: "flex", gap: 1, listStyle: "none" }}>
      {(["step_files", "step_credentials", "step_result"] as const).map((label, index) => <Box component="li" key={label} aria-current={index === currentStep ? "step" : undefined}
        sx={{ flex: 1, display: "flex", alignItems: "center", gap: .75, color: index <= currentStep ? "primary.main" : "text.secondary", fontSize: { xs: 12, sm: 14 }, fontWeight: index === currentStep ? 700 : 400 }}>
        <Box aria-hidden="true" sx={{ bgcolor: index <= currentStep ? "primary.main" : "action.hover", color: index <= currentStep ? "primary.contrastText" : "text.secondary", borderRadius: "50%", minWidth: 24, height: 24, display: "grid", placeItems: "center", fontSize: 12 }}>{index < currentStep ? "✓" : index + 1}</Box>{t(label)}
      </Box>)}
    </Box>
    <Paper variant="outlined" sx={{ p: { xs: 2.5, sm: 4 }, borderColor: isDragActive ? "primary.main" : "divider", backgroundImage: "none" }} aria-busy={busy}>
      <Stack spacing={3}>
        <Box>{done && <CheckCircleOutline color="success" sx={{ fontSize: 40, mb: 1 }} />}
          <Typography variant="h2" component="h2" ref={heading} tabIndex={-1} sx={{ outline: "none", fontSize: { xs: 22, sm: 26 } }}>{title}</Typography>
          <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>{description}</Typography>
        </Box>
        {publicKeyNotice && <Alert severity="info">{t(encrypt ? "recipient_key_loaded" : "sender_key_loaded")}</Alert>}
        {errorMessage && <Alert severity="error" ref={operationAlert} tabIndex={-1}>
          {errorMessage}{errorFile && <Typography variant="body2" sx={{ mt: 1, overflowWrap: "anywhere" }}>{errorFile}</Typography>}
        </Alert>}
        {step === 0 && !done && <>
          {buffered && <Alert severity="info">{t("buffered_mode_notice")}</Alert>}
          <Box sx={{ p: 2.5, border: "2px dashed", borderColor: isDragActive ? "primary.main" : "divider", borderRadius: 3, textAlign: "center" }}>
            <Box sx={{ mb: 2 }}>{files.length ? renderFileRows(true) : <><DescriptionOutlined sx={{ fontSize: 40, color: "primary.main", mb: 1 }} /><Typography color="text.secondary" variant="body2">{t("drag_drop")}</Typography></>}</Box>
            <input ref={fileInput} id={encrypt ? "enc-file" : "dec-file"} hidden type="file" multiple={!buffered} disabled={busy}
              onChange={handleFileSelection} />
            <Button variant="outlined" disabled={busy} onClick={openFilePicker}>{filePickerLabel}</Button>
          </Box>
          {renderPrimaryButton(t(encrypt ? "continue_password" : "continue_file"), onFileContinue, !files.length)}
        </>}
        {step === 1 && !done && <>
          <Box>{renderFileRows(false)}</Box>
          {usesPublicKeys ? <>
            <KeyFields {...{ direction, publicKey, privateKey, onPublicKey, onPrivateKey, publicKeyError, privateKeyError }} disabled={busy} />
            {encrypt && <KeyPairGeneration onUsePrivateKey={onPrivateKey} />}
          </> : <>
            <TextField inputRef={passwordInput} id={`${direction}-password`} label={t("password")} required fullWidth disabled={busy}
              type={visible ? "text" : "password"} value={password || ""} onChange={event => onPassword(event.target.value)}
              error={!!passwordError} helperText={passwordError ? t(encrypt ? "short_password" : "wrong_password") : encrypt ? t("password_tip") : " "}
              inputProps={{ autoComplete: encrypt ? "new-password" : "off", autoCapitalize: "none", spellCheck: false }} InputProps={{ endAdornment:
                <InputAdornment position="end"><Tooltip title={t(visible ? "hide_password" : "show_password")}>
                  <IconButton disabled={busy} aria-label={t(visible ? "hide_password" : "show_password")} aria-pressed={visible} onClick={() => setVisible(!visible)}>{visible ? <VisibilityOff /> : <Visibility />}</IconButton>
                </Tooltip></InputAdornment> }} />
            {passwordError && errorFile && files.length > 1 && <Typography variant="body2" color="error">{errorFile}</Typography>}
            {encrypt && <>
              {!!password && (
                <Typography variant="body2" color="text.secondary">{t("password_strength")}: {getPasswordStrengthLabel(password)}</Typography>
              )}
              <Stack spacing={1} direction={{ xs: "column", sm: "row" }}>
                <Select<PasswordGenerationKind> size="small" value={generation} onChange={handleGenerationChange} disabled={busy} inputProps={{ "aria-label": t("generate_password") }} sx={{ flex: 1 }}>
                  <MenuItem value="random">{t("random_password")}</MenuItem><MenuItem value="words">{t("word_password")}</MenuItem>
                </Select>
                <Button variant="outlined" disabled={busy} onClick={generatePassword}>{t("make_password")}</Button>
              </Stack>
              {generateError && <Alert severity="error">{t("generate_failed")}</Alert>}
              <Alert severity="info"><AlertTitle>{t("password_keep_title")}</AlertTitle>{t("password_keep")}</Alert>
              {!!password && <Box><CopyButton value={password} secret label={t("copy_password")} success={t("password_copied")} disabled={busy} /></Box>}
            </>}
          </>}
          {encrypt && <Box><Button disabled={busy} onClick={() => onMethod?.(usesPublicKeys ? "secretKey" : "publicKey")} aria-expanded={usesPublicKeys}>{t(usesPublicKeys ? "use_password" : "advanced_keys")}</Button></Box>}
          {renderStepActions(credentialLabel, onCredentialContinue, !hasCredentials)}
        </>}
        {step === 2 && !done && <>
          {renderFileRows(false)}
          <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2 }}><Typography color="text.secondary">{t("selected_method")}</Typography><Typography>{t(usesPublicKeys ? "key_method" : "password_method")}</Typography></Box>
          {renderStepActions(executeLabel, onExecute, !hasCredentials || !files.length)}
        </>}
        {busy && <Box role="status" aria-live="polite"><Stack direction="row" spacing={1.5} alignItems="center">
          <CircularProgress size={22} /><Typography>{status}</Typography>
        </Stack>{processing && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>{files.length > 1 ? `${Math.min(currentFile + 1, files.length)} / ${files.length} · ` : ""}{t("working_hint")}</Typography>}</Box>}
        {processing && onCancel && <Button color="error" onClick={() => setCancelOpen(true)}>{t("cancel_operation")}</Button>}
        {done && <>
          {renderFileRows(false)}
          {buffered && renderPrimaryButton(t(encrypt ? "download_encrypted" : "download_decrypted"), () => { onDownload?.(); setDownloadRequested(true); }, false, <DownloadOutlined />)}
          {downloadRequested && <Alert severity="info">{t("download_requested")}</Alert>}
          {!buffered && <Typography color="text.secondary" role="status">{t("download_check")}</Typography>}
          {encrypt && !usesPublicKeys && <>
            <Alert severity="info"><AlertTitle>{t("password_keep_title")}</AlertTitle>{t("password_keep")}<br />{t("password_share")}</Alert>
            <Box><CopyButton value={password} secret label={t("copy_password")} success={t("password_copied")} /></Box>
          </>}
          {encrypt && usesPublicKeys && <>
            <Alert severity="info">{t("after_enc_note_one")}</Alert>
            <Button variant="outlined" disabled={linkPending} onClick={createShareableLink}>{t("create_shareable_link")}</Button>
            {linkError && <Alert severity="error">{t("invalid_keys_input")}</Alert>}
            {shareableLink && <><TextField label={t("public_link")} value={shareableLink} InputProps={{ readOnly: true }} fullWidth helperText={t("create_shareable_link_note")} />
              <Box><CopyButton value={shareableLink} label={t("copy_link")} success={t("create_shareable_link_copied")} /></Box></>}
          </>}
          <Divider /><Button onClick={onReset} variant={buffered ? "outlined" : "contained"}>{t("start_again")}</Button>
        </>}
        {operationError && !done && <Button variant="outlined" disabled={busy} onClick={onReset}>{t("start_again")}</Button>}
      </Stack>
    </Paper>
    <FileInfoDialog file={selectedInfo} onClose={() => setSelectedInfo(null)} />
    <Dialog open={cancelOpen} onClose={() => setCancelOpen(false)}
      aria-labelledby={`${cancelDialogId}-title`} aria-describedby={`${cancelDialogId}-description`}>
      <DialogTitle id={`${cancelDialogId}-title`}>{t("cancel_title")}</DialogTitle>
      <DialogContent><DialogContentText id={`${cancelDialogId}-description`}>{t("cancel_description")}</DialogContentText></DialogContent>
      <DialogActions><Button onClick={() => setCancelOpen(false)}>{t("keep_processing")}</Button><Button color="error" onClick={() => { onCancel?.(); setCancelOpen(false); }}>{t("cancel_operation")}</Button></DialogActions>
    </Dialog>
  </Box>;
}
