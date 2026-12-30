import { Platform } from "react-native";

import { decodeText, parseCsv } from "./stock-import";

const MAX_FILE_SIZE = 5 * 1024 * 1024;

export type ImportFile =
  | { status: "ok"; name: string; table: string[][] }
  | { status: "cancelled" | "too_large" };

async function readBytes(uri: string): Promise<Uint8Array> {
  if (Platform.OS === "web") return new Uint8Array(await (await fetch(uri)).arrayBuffer());
  const FileSystem = await import("expo-file-system/legacy");
  const base64 = await FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
  return Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
}

export async function readTable(bytes: Uint8Array): Promise<string[][]> {
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // .xlsx
  const isOldExcel = bytes[0] === 0xd0 && bytes[1] === 0xcf; // .xls
  if (!isZip && !isOldExcel) return parseCsv(decodeText(bytes));
  // Module volumineux : chargé seulement pour un fichier Excel.
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(bytes, { type: "array" });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1, defval: "" });
  return rows.map((row) => row.map(String));
}

/** Le fichier est lu sur le téléphone ; il n'est envoyé nulle part. */
export async function pickImportFile(): Promise<ImportFile> {
  const DocumentPicker = await import("expo-document-picker");
  // Android attribue des types variables aux CSV : le contenu est vérifié ensuite.
  const result = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true });
  if (result.canceled) return { status: "cancelled" };
  const [file] = result.assets;
  if ((file.size ?? 0) > MAX_FILE_SIZE) return { status: "too_large" };
  return { status: "ok", name: file.name, table: await readTable(await readBytes(file.uri)) };
}
