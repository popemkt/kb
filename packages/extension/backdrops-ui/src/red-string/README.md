# Red String of Fate

Choose `backdrops.red-string` in Backdrop Studio. Switch between Twilight Knot
(`twilight`) and Celestial Loom (`loom`). In **Page head**, turn on **Interact**
and brush across the silk. Camera sway controls the viewpoint separately from
Pointer brush. At 0 the camera holds still, at 0.65 its pointer travel is 32.5%
of the full excursion, and at 2 it uses the entire range. Use Breeze to compare
the hanging and lifted poses. Tension sets the response time. Typing lowers
wind pressure gradually. A write lights the strands in order along their length.

## Authoring

Both variants use 360 units of height, positive y down and positive z toward
the eye. The composition hook is the horizontal origin. Fit the pattern before
posing it. A resize changes the projection of the same objects.

Twilight uses a single local 2172 × 1792 straight-alpha WebP atlas, imported
only when requested. Its five plates are sky, cloud bank, distant ranges,
near hill and town. The row offsets and safe sampling bounds live in
`sky.ts`. Preserve the painted margins behind the ridge and the hill when
repacking. Check both camera extremes at wide aspect ratios.

Keep tied crossings on one joint. Flexible lengths use a chain of shared pivots
and rest-space tangents. A fibre starts at the braid's last link. Wind and
gravity change the angles, while the section lengths stay fixed. The vertex
shader skins positions and tangents to the matrix palette. The static geometry
and contact shadows need no per-frame updates.

Loom draws its stars and water procedurally. Use the same pool for a moored
filament and its reflection. Its height determines camera travel, so the
filament, contact light, wake and lake move together. The reflection mesh
extends behind the pin to carry the far half of the wake. Only the part below
the pin reflects the filament. A free weight has no pool.

## Checks

Run the backdrop UI package's `src/red-string` tests with the GPU scene
contract. In Studio, reverse a fast brush over the frays at maximum strength,
then watch a long and short free end settle beside a moored line. Check the
header with both themes, at phone and wide sizes, and with reduced motion.
See the [backdrop criteria](../../../../../docs/backdrops.md).
