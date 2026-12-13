import { describe, expect, it, vi } from "vitest";
import { EncryptedRoomUnsupportedError, MatrixProvider } from "../src/transports/matrix.js";
import type { MatrixClientPort } from "../src/transports/matrix-client.js";
import { fakeMatrixClient } from "./matrix-fakes.js";

const ROOM = "!room:server";

function makeProvider() {
  const client = fakeMatrixClient();
  const provider = new MatrixProvider(
    { homeserverUrl: "https://matrix.example.org", accessToken: "tok" },
    () => false,
    () => client as unknown as MatrixClientPort
  );
  return { provider, client };
}

function fakeCrypto(encrypted: boolean) {
  return {
    isRoomEncrypted: vi.fn(async () => encrypted),
    encryptMedia: vi.fn(async (data: Buffer) => ({
      buffer: Buffer.concat([Buffer.from("ENC:"), data]),
      file: { key: { kty: "oct", k: "key" }, iv: "iv", hashes: { sha256: "hash" }, v: "v2" },
    })),
  };
}

describe("MatrixProvider.sendFile", () => {
  it("先上传字节再发 m.file，文件名与大小进入内容", async () => {
    const { provider, client } = makeProvider();
    await provider.connect();

    const eventId = await provider.sendFile(ROOM, {
      name: "report.txt",
      data: Buffer.from("hello"),
      mimetype: "text/plain",
    });

    expect(eventId).toBe("$sent");
    expect(client.uploadContent).toHaveBeenCalledWith(Buffer.from("hello"), "text/plain");
    expect(client.sendMessage).toHaveBeenCalledWith(ROOM, {
      msgtype: "m.file",
      body: "report.txt",
      filename: "report.txt",
      info: { mimetype: "text/plain", size: 5 },
      url: "mxc://server/uploaded",
    });
  });

  it("未连接时报与文本发送相同的可读错误", async () => {
    const { provider } = makeProvider();

    await expect(
      provider.sendFile(ROOM, { name: "a.txt", data: Buffer.from("a"), mimetype: "text/plain" })
    ).rejects.toThrow("Matrix client not connected");
  });

  it("上传失败会拒绝，不发送消息", async () => {
    const { provider, client } = makeProvider();
    await provider.connect();
    client.uploadContent.mockRejectedValueOnce(new Error("upload exploded"));

    await expect(
      provider.sendFile(ROOM, { name: "a.txt", data: Buffer.from("a"), mimetype: "text/plain" })
    ).rejects.toThrow("upload exploded");
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it("加密房间先加密再上传，内容带 file 而不是明文 url", async () => {
    const { provider, client } = makeProvider();
    const crypto = fakeCrypto(true);
    client.crypto = crypto as unknown as Record<string, unknown>;
    await provider.connect();

    await provider.sendFile(ROOM, { name: "secret.txt", data: Buffer.from("hello"), mimetype: "text/plain" });

    expect(crypto.isRoomEncrypted).toHaveBeenCalledWith(ROOM);
    expect(crypto.encryptMedia).toHaveBeenCalledWith(Buffer.from("hello"));
    expect(client.uploadContent).toHaveBeenCalledWith(Buffer.from("ENC:hello"), "application/octet-stream");
    const content = client.sendMessage.mock.calls[0]![1] as Record<string, unknown>;
    expect(content).toMatchObject({
      msgtype: "m.file",
      body: "secret.txt",
      info: { mimetype: "text/plain", size: 5 },
      file: { url: "mxc://server/uploaded", v: "v2", iv: "iv", hashes: { sha256: "hash" }, key: { kty: "oct" } },
    });
    expect(content.url).toBeUndefined();
  });

  it("crypto 在场但房间未加密时仍走明文 url", async () => {
    const { provider, client } = makeProvider();
    client.crypto = fakeCrypto(false) as unknown as Record<string, unknown>;
    await provider.connect();

    await provider.sendFile(ROOM, { name: "plain.txt", data: Buffer.from("hi"), mimetype: "text/plain" });

    const content = client.sendMessage.mock.calls[0]![1] as Record<string, unknown>;
    expect(content.url).toBe("mxc://server/uploaded");
    expect(content.file).toBeUndefined();
  });

  it("加密房间但没有 crypto 时拒绝发送，绝不降级成明文", async () => {
    const { provider, client } = makeProvider();
    client.getRoomStateEvent.mockResolvedValue({ algorithm: "m.megolm.v1.aes-sha2" });
    await provider.connect();

    await expect(
      provider.sendFile(ROOM, { name: "secret.txt", data: Buffer.from("hello"), mimetype: "text/plain" })
    ).rejects.toBeInstanceOf(EncryptedRoomUnsupportedError);
    expect(client.uploadContent).not.toHaveBeenCalled();
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it("加密房间但没有 crypto 时 sendMessage/editMessage 也拒绝明文", async () => {
    const { provider, client } = makeProvider();
    client.getRoomStateEvent.mockResolvedValue({ algorithm: "m.megolm.v1.aes-sha2" });
    await provider.connect();

    await expect(provider.sendMessage(ROOM, "hi")).rejects.toBeInstanceOf(EncryptedRoomUnsupportedError);
    await expect(provider.editMessage(ROOM, "$m", "hi")).rejects.toBeInstanceOf(EncryptedRoomUnsupportedError);
    expect(client.sendMessage).not.toHaveBeenCalled();
  });

  it("读不到房间加密状态时也保守拒绝，不猜成明文", async () => {
    const { provider, client } = makeProvider();
    client.getRoomStateEvent.mockRejectedValue(new Error("network down"));
    await provider.connect();

    await expect(
      provider.sendFile(ROOM, { name: "secret.txt", data: Buffer.from("hello"), mimetype: "text/plain" })
    ).rejects.toBeInstanceOf(EncryptedRoomUnsupportedError);
    expect(client.uploadContent).not.toHaveBeenCalled();
  });

  it("M_NOT_FOUND 表示房间没有加密状态，按明文发送", async () => {
    const { provider, client } = makeProvider();
    client.getRoomStateEvent.mockRejectedValue(Object.assign(new Error("not found"), { errcode: "M_NOT_FOUND", statusCode: 404 }));
    await provider.connect();

    await expect(
      provider.sendFile(ROOM, { name: "plain.txt", data: Buffer.from("hi"), mimetype: "text/plain" })
    ).resolves.toBe("$sent");
    expect(client.sendMessage).toHaveBeenCalled();
  });

  it("assertSendable：加密房无 crypto 拒绝，明文房与有 crypto 的加密房放行", async () => {
    const plain = makeProvider();
    plain.client.getRoomStateEvent.mockRejectedValue(
      Object.assign(new Error("not found"), { errcode: "M_NOT_FOUND", statusCode: 404 })
    );
    await plain.provider.connect();
    await expect(plain.provider.assertSendable(ROOM)).resolves.toBeUndefined();

    const noCrypto = makeProvider();
    noCrypto.client.getRoomStateEvent.mockResolvedValue({ algorithm: "m.megolm.v1.aes-sha2" });
    await noCrypto.provider.connect();
    await expect(noCrypto.provider.assertSendable(ROOM)).rejects.toBeInstanceOf(EncryptedRoomUnsupportedError);

    const withCrypto = makeProvider();
    withCrypto.client.crypto = fakeCrypto(true) as unknown as Record<string, unknown>;
    await withCrypto.provider.connect();
    await expect(withCrypto.provider.assertSendable(ROOM)).resolves.toBeUndefined();
  });
});
