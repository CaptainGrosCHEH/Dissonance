"""OMEMO reference peer for the interoperability test (tests/omemo-interop.test.mjs).

Uses python-oldmemo (OMEMO 0.3) or, with the argument "2", python-twomemo (OMEMO 2, urn:xmpp:omemo:2):
Syndace's libraries used by Gajim and Slixmpp, implementations independent of ours that interoperate
with Conversations, Dino, Kaidan… Talks JSON lines on stdin/stdout:
  test -> peer : {"id", "cmd": "init"|"encrypt"|"decrypt"|"info", ...}  answered {"id", "ok", ...}
  peer -> test : {"cb", "op": "publish"|"fetch"|"send", ...}           answered {"cb", "ok", ...}
The test relays the XMPP side (PEP, messages) through a real connection to the server.
"""
import asyncio
import base64
import json
import sys
import xml.etree.ElementTree as ET

import oldmemo
import oldmemo.etree
import omemo
import twomemo
import twomemo.etree
from omemo.storage import Just, Maybe, Nothing, Storage
from omemo.types import DeviceInformation, JSONType, TrustLevel

V2 = len(sys.argv) > 1 and sys.argv[1] == "2"
NS = twomemo.twomemo.NAMESPACE if V2 else oldmemo.oldmemo.NAMESPACE
ETREE = twomemo.etree if V2 else oldmemo.etree
DEVICES_NODE = f"{NS}:devices" if V2 else f"{NS}.devicelist"
SCE = "urn:xmpp:sce:1"
ET.register_namespace("", NS)
pending = {}
cb_seq = 0
loop = None


def out(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


async def call(op, **kw):
    """Asks the test (XMPP side) to do something."""
    global cb_seq
    cb_seq += 1
    fut = loop.create_future()
    pending[cb_seq] = fut
    out({"cb": cb_seq, "op": op, **kw})
    res = await fut
    if not res.get("ok"):
        raise Exception(res.get("error", "callback failed"))
    return res


class MemStorage(Storage):
    def __init__(self):
        super().__init__()
        self.data = {}

    async def _load(self, key: str) -> Maybe[JSONType]:
        return Just(self.data[key]) if key in self.data else Nothing()

    async def _store(self, key: str, value: JSONType) -> None:
        self.data[key] = value

    async def _delete(self, key: str) -> None:
        self.data.pop(key, None)


class Peer(omemo.SessionManager):
    @staticmethod
    async def _upload_bundle(bundle):
        el = ETREE.serialize_bundle(bundle)
        if V2:
            await call("publish", node=f"{NS}:bundles", item=str(bundle.device_id), xml=ET.tostring(el, encoding="unicode"))
        else:
            await call("publish", node=f"{NS}.bundles:{bundle.device_id}", xml=ET.tostring(el, encoding="unicode"))

    @staticmethod
    async def _download_bundle(namespace, bare_jid, device_id):
        if V2:
            res = await call("fetch", jid=bare_jid, node=f"{NS}:bundles", item=str(device_id))
        else:
            res = await call("fetch", jid=bare_jid, node=f"{NS}.bundles:{device_id}")
        if not res.get("xml"):
            raise omemo.BundleDownloadFailed("no bundle")
        return ETREE.parse_bundle(ET.fromstring(res["xml"]), bare_jid, device_id)

    @staticmethod
    async def _delete_bundle(namespace, device_id):
        pass

    @staticmethod
    async def _upload_device_list(namespace, device_list):
        el = ETREE.serialize_device_list(device_list)
        await call("publish", node=DEVICES_NODE, xml=ET.tostring(el, encoding="unicode"))

    @staticmethod
    async def _download_device_list(namespace, bare_jid):
        res = await call("fetch", jid=bare_jid, node=DEVICES_NODE)
        if not res.get("xml"):
            return {}
        return ETREE.parse_device_list(ET.fromstring(res["xml"]))

    async def _evaluate_custom_trust_level(self, device: DeviceInformation) -> TrustLevel:
        return TrustLevel.TRUSTED

    async def _make_trust_decision(self, undecided, identifier):
        for d in undecided:
            await self.set_trust(d.bare_jid, d.identity_key, "TRUSTED")

    @staticmethod
    async def _send_message(message, bare_jid):
        el = ETREE.serialize_message(message)
        await call("send", to=bare_jid, xml=ET.tostring(el, encoding="unicode"), empty=True)


sm = None
jid = None


async def handle(req):
    global sm, jid
    cmd = req["cmd"]
    if cmd == "init":
        jid = req["jid"]
        backend = twomemo.Twomemo(MemStorage()) if V2 else oldmemo.Oldmemo(MemStorage())
        sm = await Peer.create([backend], MemStorage(), jid, None, "TRUSTED")
        info = await sm.get_own_device_information()
        return {"deviceId": info[0].device_id, "fingerprint": info[0].identity_key.hex()}
    if cmd == "encrypt":
        # a real client learns device lists from PEP notifications; here we ask the server each time
        for j in req["to"]:
            await sm.refresh_device_lists(j)
        plain = req["text"].encode()
        if V2:  # OMEMO 2 encrypts a Stanza Content Encryption envelope (XEP-0420)
            env = ET.Element(f"{{{SCE}}}envelope")
            body = ET.SubElement(ET.SubElement(env, f"{{{SCE}}}content"), "{jabber:client}body")
            body.text = req["text"]
            ET.SubElement(env, f"{{{SCE}}}rpad").text = "xyz"
            ET.SubElement(env, f"{{{SCE}}}from", jid=jid)
            plain = ET.tostring(env, encoding="unicode").encode()
        msgs, errors = await sm.encrypt(frozenset(req["to"]), {NS: plain})
        if errors:
            return {"ok": False, "error": repr(errors)}
        msg = next(iter(msgs))
        return {"xml": ET.tostring(ETREE.serialize_message(msg), encoding="unicode")}
    if cmd == "decrypt":
        el = ET.fromstring(req["xml"])
        if V2:
            msg = twomemo.etree.parse_message(el, req["from"])
        else:
            msg = await oldmemo.etree.parse_message(el, req["from"], jid, sm)
        plain, device, _ = await sm.decrypt(msg)
        text = plain.decode() if plain is not None else None
        if V2 and text is not None:
            env = ET.fromstring(text)
            frm = env.find(f"{{{SCE}}}from")
            if frm is None or frm.get("jid", "").split("/")[0] != req["from"]:
                return {"ok": False, "error": "SCE <from/> missing or wrong: " + text}
            text = env.find(f"{{{SCE}}}content/{{jabber:client}}body").text
        return {"text": text, "deviceId": device.device_id, "fingerprint": device.identity_key.hex()}
    if cmd == "aesgcm":  # decrypts an encrypted file the way Conversations does (XEP-0454)
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM
        frag = bytes.fromhex(req["fragment"])
        iv, key = frag[:-32], frag[-32:]
        return {"data": base64.b64encode(AESGCM(key).decrypt(iv, base64.b64decode(req["data"]), None)).decode()}
    if cmd == "devices":
        await sm.refresh_device_lists(req["jid"])
        info = await sm.get_device_information(req["jid"])
        return {"devices": sorted(d.device_id for d in info)}
    raise Exception("unknown command " + cmd)


async def run(req):
    try:
        res = await handle(req)
        out({"id": req["id"], "ok": res.pop("ok", True), **res})
    except Exception as e:  # noqa: BLE001 - reported to the test
        out({"id": req["id"], "ok": False, "error": f"{type(e).__name__}: {e}"})


async def main():
    global loop
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader()
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)
    while True:
        line = await reader.readline()
        if not line:
            break
        req = json.loads(line)
        if "cb" in req:
            fut = pending.pop(req["cb"], None)
            if fut and not fut.done():
                fut.set_result(req)
        else:
            asyncio.create_task(run(req))


asyncio.run(main())
