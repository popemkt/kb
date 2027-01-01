/** A model beside the scene that shows it, read in. What it is painted with in Blender comes too; a scene that paints it itself disposes that. */
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";

export async function readModel(url: string): Promise<GLTF> {
  const buffer = await (await fetch(url)).arrayBuffer();
  return new GLTFLoader().parseAsync(buffer, "");
}
