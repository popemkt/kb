/**
 * The two of them and the cat as they were moulded in Blender (`folk.py`), the
 * two hung on bones by name. `rig.ts` says where the bones go, `folk.ts` paints them.
 */
import { Mesh, SkinnedMesh, Uint8BufferAttribute, type BufferGeometry } from "three/webgpu";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import castUrl from "./folk.glb?url&inline";
import { JOINTS } from "./rig";

/** What a part of them is, as the mould has it. */
export const PART = {
  skin: 1,
  hair: 2,
  coat: 3,
  legs: 4,
  shoes: 5,
  scarf: 6,
  case: 7,
  strap: 8,
  trim: 9,
  sole: 10,
  metal: 11,
  fur: 12,
  pale: 13,
  nose: 14,
  eye: 15,
} as const;
export type Part = keyof typeof PART;

/** Their shapes, every point of the two told its bones by their place in `JOINTS`, and the cat's. */
export interface Cast {
  readonly her: BufferGeometry;
  readonly him: BufferGeometry;
  readonly cat: BufferGeometry;
}

export async function loadCast(): Promise<Cast> {
  const buffer = await (await fetch(castUrl)).arrayBuffer();
  const { scene } = await new GLTFLoader().parseAsync(buffer, "");
  const moulded = (name: keyof Cast): Mesh => {
    const mesh = scene.getObjectByName(name);
    if (!(mesh instanceof Mesh)) throw new Error(`Nobody is moulded as ${name}`);
    // Only the shape is kept: `figure.ts` paints it.
    for (const material of [mesh.material].flat()) material.dispose();
    return mesh;
  };
  const hung = (name: keyof Cast): BufferGeometry => {
    const mesh = moulded(name);
    if (!(mesh instanceof SkinnedMesh)) throw new Error(`${name} has no bones`);
    const joints = mesh.skeleton.bones.map((bone) =>
      JOINTS.findIndex((joint) => bone.name.startsWith(joint)),
    );
    const bones = Uint8Array.from(
      mesh.geometry.getAttribute("skinIndex").array,
      (bone) => joints[Number(bone)] ?? 0,
    );
    mesh.geometry.setAttribute("skinIndex", new Uint8BufferAttribute(bones, 4));
    return mesh.geometry;
  };
  return { her: hung("her"), him: hung("him"), cat: moulded("cat").geometry };
}
