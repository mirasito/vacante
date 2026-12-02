// Ключи и письма ассистента для чатов @manager_vacante (.claude/skills/answer-chats/SKILL.md).
// Запуск из корня репозитория, Node 22.18+ (TypeScript без сборки):
//   node server/tools/box.ts keygen <файл ключа>          закрытый ключ в файл (только для владельца), открытый — в вывод
//   node server/tools/box.ts open <файл ключа> <inbox.json> разговоры из письма сервера (поле box) — в вывод
//   node server/tools/box.ts seal <server_key> <ответы.json> письмо с ответами для сервера — в вывод одной строкой
// Закрытый ключ живёт только в файле на машине ассистента; после запуска файл удаляется.
import { readFileSync, writeFileSync } from "node:fs";
import { createPrivateKey } from "node:crypto";

import { newKeyPair, open, seal, type Sealed } from "../src/seal.ts";

const [cmd, a, b] = process.argv.slice(2);
const fail = (text: string): never => {
  console.error(text);
  process.exit(2);
};

if (cmd === "keygen" && a) {
  const { privateKey, publicKey } = newKeyPair();
  writeFileSync(a, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
  console.log(publicKey);
} else if (cmd === "open" && a && b) {
  const key = createPrivateKey(readFileSync(a));
  const file = JSON.parse(readFileSync(b, "utf8")) as { box?: Sealed } & Sealed;
  console.log(JSON.stringify(open(file.box ?? file, key), null, 2));
} else if (cmd === "seal" && a && b) {
  const data = JSON.parse(readFileSync(b, "utf8")) as unknown;
  console.log(JSON.stringify(seal(data, a)));
} else {
  fail("node server/tools/box.ts keygen <ключ> | open <ключ> <inbox.json> | seal <server_key> <ответы.json>");
}
