"""A GLB written by hand: meshes, where copies of them stand, and arrays of numbers beside them."""

import json, struct, zlib
import numpy as np

KIND = {
    np.dtype("float32"): 5126,
    np.dtype("uint16"): 5123,
    np.dtype("uint32"): 5125,
    np.dtype("uint8"): 5121,
    np.dtype("int8"): 5120,
    np.dtype("int16"): 5122,
}


class Glb:
    def __init__(self):
        self.bin = bytearray()
        self.views, self.acc, self.meshes, self.nodes, self.extras = [], [], [], [], {}

    def view(self, data):
        while len(self.bin) % 4:
            self.bin.append(0)
        self.views.append(dict(buffer=0, byteOffset=len(self.bin), byteLength=len(data)))
        self.bin += data
        return len(self.views) - 1

    def accessor(self, a, norm=False, bounds=False):
        a = np.ascontiguousarray(a)
        d = dict(
            bufferView=self.view(a.tobytes()),
            componentType=KIND[a.dtype],
            count=len(a),
            type={1: "SCALAR", 2: "VEC2", 3: "VEC3", 4: "VEC4"}[1 if a.ndim == 1 else a.shape[1]],
        )
        if norm:
            d["normalized"] = True
        if bounds:
            d["min"], d["max"] = a.min(0).tolist(), a.max(0).tolist()
        self.acc.append(d)
        return len(self.acc) - 1

    def mesh(self, name, k, places=None):
        """`k` as the kit has it: corners that are alike are one."""
        n = np.clip(np.round(k["n"] * 127), -127, 127).astype(np.int8)
        stuff = np.stack([k["part"], np.clip(k["open"] * 255, 0, 255)], 1).astype(np.uint8)
        v = k["v"].astype(np.float32)
        on = k["on"].astype(np.float32)
        key = np.concatenate([np.round(v, 4), n, stuff, np.round(on, 3)], 1)
        _, first, back = np.unique(key, axis=0, return_index=True, return_inverse=True)
        f = back.reshape(-1)[k["f"]].astype(np.uint16 if len(first) < 65536 else np.uint32).ravel()
        pad = lambda a: np.concatenate([a, np.zeros((len(a), 4 - a.shape[1]), a.dtype)], 1)
        at = dict(
            POSITION=self.accessor(v[first], bounds=True),
            _FACE=self.accessor(pad(n[first]), True),
            _STUFF=self.accessor(pad(stuff[first]), True),
            _ON=self.accessor(on[first]),
        )
        self.meshes.append(dict(name=name, primitives=[dict(attributes=at, indices=self.accessor(f))]))
        node = dict(name=name, mesh=len(self.meshes) - 1)
        if places:
            node["extensions"] = dict(
                EXT_mesh_gpu_instancing=dict(attributes={k: self.accessor(*v) for k, v in places.items()})
            )
        self.nodes.append(node)
        return len(first), len(f) // 3

    def packed(self, a):
        """A map, each row told by how it differs along itself, high bytes before low, and squeezed."""
        a = np.asarray(a)
        d = np.diff(a.astype(np.int64), axis=-1, prepend=0)
        d = (d & (0xFFFF if a.dtype == np.uint16 else 0xFF)).astype(a.dtype)
        raw = (
            (d >> 8).astype(np.uint8).tobytes() + (d & 255).astype(np.uint8).tobytes()
            if a.dtype == np.uint16
            else d.tobytes()
        )
        return dict(view=self.view(zlib.compress(raw, 9)), shape=list(a.shape), wide=a.dtype == np.uint16)

    def raw(self, a):
        return dict(view=self.view(np.ascontiguousarray(a, np.float32).tobytes()), shape=list(a.shape))

    def save(self, path):
        doc = dict(
            asset=dict(version="2.0", generator="kb line.py"),
            extensionsUsed=["EXT_mesh_gpu_instancing", "KHR_mesh_quantization"],
            extensionsRequired=["EXT_mesh_gpu_instancing", "KHR_mesh_quantization"],
            scene=0,
            scenes=[dict(nodes=list(range(len(self.nodes))))],
            nodes=self.nodes,
            meshes=self.meshes,
            accessors=self.acc,
            bufferViews=self.views,
            buffers=[dict(byteLength=len(self.bin))],
            extras=self.extras,
        )
        j = json.dumps(doc, separators=(",", ":")).encode()
        j += b" " * (-len(j) % 4)
        b = bytes(self.bin) + b"\0" * (-len(self.bin) % 4)
        open(path, "wb").write(
            struct.pack("<III", 0x46546C67, 2, 28 + len(j) + len(b))
            + struct.pack("<II", len(j), 0x4E4F534A)
            + j
            + struct.pack("<II", len(b), 0x004E4942)
            + b
        )
