// Catalogue des outils de la Retouche IA. Les consignes sont en anglais : c'est la langue que les modèles suivent le mieux.
// Aucune n'a encore été essayée sur un vrai modèle : à contrôler photo par photo avant de s'y fier.
export type IaZone = "visage" | "peau" | "cheveux" | "coiffure" | "vetements" | "buste" | "personne" | "fond" | "tout";
export interface IaTool {
  id: string; fam: string; name: string; hint: string; zone: IaZone; prompt: string;
  /** Cinq niveaux (texte mis à la place de {S}) et le niveau proposé d'abord (1 à 5). */
  levels?: string[]; def?: number;
  /** Les niveaux sont des modèles d'objet (taille, épaisseur), pas une force. */
  variant?: boolean;
  /** Couleurs proposées : nom affiché, texte mis à la place de {COLOR}. */
  colors?: [string, string][];
}

export const IA_ZONES: [IaZone, string][] = [["visage", "Visage"], ["peau", "Peau (visage et corps)"], ["cheveux", "Cheveux"], ["coiffure", "Cheveux et leur tour"], ["vetements", "Vêtements"], ["buste", "Cou, buste et vêtements"], ["personne", "Personne entière"], ["fond", "Fond"], ["tout", "Toute la photo"]];

/** Phrase ajoutée quand le modèle reçoit la zone peinte. */
export const IA_MASK_NOTE = " Edit only inside the white area of the mask. Everything outside the mask stays exactly as in the original.";

/** Consigne écrite par l'utilisateur. */
export const IA_FREE: IaTool = { id: "libre", fam: "Consigne libre", name: "Votre consigne", hint: "Écrivez ce que l'IA doit changer, en une phrase simple. Une seule chose à la fois.", zone: "personne", prompt: "This is a retouch of the same photograph, not a new image. {TEXT} Keep the person's identity, facial features, skin tone and undertone exactly as in the original; do not lighten the skin. Keep the pose, framing, background and lighting. Change nothing else." };

export const IA_TOOLS: IaTool[] = [
 {
  "id": "look_portrait_studio",
  "fam": "Looks",
  "name": "Portrait studio",
  "hint": "Le portrait de studio soigné : teint unifié, regard net, traits définis par la lumière, sans rien déformer.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's face a polished studio-portrait finish, as delivered by a high-end portrait retoucher. Intensity: {S}. Even the complexion with dodge-and-burn style retouching and remove temporary blemishes. Soften the shadows under the eyes. Reduce oily shine on the forehead, nose and chin to a soft satin sheen. Make the eyes clear, with clean natural catchlights, and the eyebrows and lashes neat and defined. Add gentle definition to the cheekbones, jawline and lips through light and tone only, never by reshaping. The face keeps the same overall brightness as the neck. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable, nothing looks retouched",
   "light and natural, like a very good day in front of the camera",
   "moderate, clearly polished but still natural",
   "pronounced, magazine-level polish with skin texture still visible",
   "strong, full glossy-magazine finish with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_naturel_plus",
  "fam": "Looks",
  "name": "Naturel +",
  "hint": "Nettoyage invisible : la même personne, un jour où sa peau est belle.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Apply an invisible clean-up to the person's face. Scope: {S}. Remove only temporary blemishes: pimples, small spots, redness, shaving irritation and stray hairs lying on the skin. Soften the shadows under the eyes by about a third. Even small patches of irregular tone. The result looks like the same person on a good skin day: no makeup is added and the skin surface is not smoothed or blurred. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "minimal, only the two or three most visible blemishes",
   "light, the clearly visible blemishes",
   "moderate, all visible blemishes and redness",
   "thorough, all blemishes, redness and small tonal patches",
   "very thorough, every temporary blemish while the skin stays fully textured"
  ],
  "def": 2
 },
 {
  "id": "look_bonne_mine",
  "fam": "Looks",
  "name": "Bonne mine",
  "hint": "Visage reposé : cernes et fatigue atténués, teint frais, sans maquillage.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Make the person look rested and fresh, as after a full night of sleep. Intensity: {S}. Reduce the under-eye bags and dark circles while keeping the natural lower-eyelid crease. Remove dullness and tired redness. Add a slight healthy warmth on the cheeks, within the person's own skin colour. Make the lips look hydrated and the whites of the eyes a touch cleaner. No makeup is added. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, a hint of freshness",
   "light and natural",
   "moderate, visibly rested",
   "pronounced, fully rested",
   "strong, perfectly rested with the lower-eyelid crease still present"
  ],
  "def": 2
 },
 {
  "id": "look_tapis_rouge",
  "fam": "Looks",
  "name": "Tapis rouge",
  "hint": "Le grand look glamour : peau lumineuse, regard maquillé, lèvres satinées.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person a red-carpet glam finish. Intensity: {S}. Skin: even, luminous and refined, with texture still visible at close range. Eyes: groomed, symmetrical eyebrows in their own shape, lashes defined with mascara, a soft eyeshadow in bronze and brown tones, clean bright catchlights. Lips: a satin lip colour in a shade that suits the person's complexion, following the natural lip line exactly. Cheekbones: a soft highlight that follows the existing light. All definition comes from makeup and light, never from reshaping. Foundation matches the person's own skin colour exactly. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, a sheer hint of makeup",
   "light, elegant and natural",
   "moderate, clearly made up",
   "pronounced, full evening glam",
   "strong, full red-carpet glam with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_mariee_douce",
  "fam": "Looks",
  "name": "Mariée douce",
  "hint": "Finition mariage : peau lumineuse, regard reposé, lèvres naturelles ; voile, robe et bijoux intacts.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person a soft bridal finish. Intensity: {S}. Skin: luminous and even, with fine texture visible. Cheekbones: a soft warm glow within the person's own skin colour. Eyes: bright and rested, lashes gently defined. Lips: a natural satin tint close to the person's own lip colour, following the natural lip line. Teeth: cleaned of any yellow cast, staying a natural ivory. Keep the veil, headpiece, head wrap, dress, lace, embroidery and every piece of jewellery strictly identical. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable",
   "light and natural",
   "moderate, clearly luminous",
   "pronounced, magazine bridal finish",
   "strong, full bridal glam with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_editorial",
  "fam": "Looks",
  "name": "Éditorial",
  "hint": "Couverture de magazine : contours sculptés par l'ombre, sourcils et lèvres précis.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's face a fashion-editorial finish. Intensity: {S}. Refine the skin while keeping its texture visible. Add sculpted contour under the cheekbones and along the jaw using light and shadow only. Make the eyebrows crisp in their own shape, the lash line defined and the lip contour precise. Raise micro-contrast slightly on the eyes, brows and lips. Colour saturation stays natural and slightly restrained. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, a hint of definition",
   "light, refined",
   "moderate, clearly sculpted",
   "pronounced, strong editorial contour",
   "strong, high-fashion contour with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_cine",
  "fam": "Looks",
  "name": "Ciné",
  "hint": "Modelé de cinéma : côté ombre un peu plus profond, hautes lumières douces.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's face a cinematic portrait finish. Intensity: {S}. The main light keeps coming from the same side and the same height as in the original. Deepen the shadow side of the face gently so the facial planes read with more depth. Give the highlights on the forehead, nose and cheekbones a smooth, soft roll-off. The skin is camera-ready with visible texture. The shadows stay open, with detail visible in the darkest skin and in the hair. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop and background unchanged, and keep the direction and colour of the light. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely deeper shadows",
   "light, gentle depth",
   "moderate, clear modelling",
   "pronounced, dramatic modelling with open shadows",
   "strong, low-key modelling with detail still visible in the shadows"
  ],
  "def": 2
 },
 {
  "id": "look_gentleman",
  "fam": "Looks",
  "name": "Gentleman",
  "hint": "Homme soigné, sans maquillage : brillance calmée, boutons de rasage retirés, barbe nette.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the man a well-groomed finish, with no makeup. Intensity: {S}. Keep the character and texture of his skin. Reduce oily shine to a soft satin sheen and reduce under-eye fatigue. Remove razor bumps, ingrown-hair spots and shaving irritation on the cheeks, jaw and neck. Tidy the edges of the beard and moustache into clean, natural lines, and even the beard density slightly where it is patchy, with hairs of the existing colour. Define the jaw and brow through contrast and light only. The beard keeps its length, style and colour, grey hairs included. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable",
   "light and natural",
   "moderate, clearly groomed",
   "pronounced, sharp grooming",
   "strong, barber-fresh finish with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_eclat_ebene",
  "fam": "Looks",
  "name": "Éclat ébène",
  "hint": "Pensé pour les peaux foncées : reflets maîtrisés, teint riche et profond, jamais éclairci.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's deep skin a rich, luminous finish. Intensity: {S}. The skin stays exactly as dark as in the original, with its warm undertone. Shape the existing highlights on the forehead, nose bridge, cheekbones and cupid's bow into a soft, controlled glow; the highlights stay present. Gently blend patches of hyperpigmentation and the darker areas around the mouth and eyes toward the person's own surrounding skin colour, never lighter than it. Replace ashy or grey patches with moisturised-looking skin of the person's own colour. Detail stays visible in the darkest shadows. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, highlights barely refined",
   "light and natural glow",
   "moderate, clearly luminous",
   "pronounced, rich magazine glow",
   "strong, deep luminous finish with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_portrait_pro",
  "fam": "Looks",
  "name": "Portrait pro",
  "hint": "Photo de CV ou d'entreprise : propre, neutre, sans aucun effet glamour.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person a clean professional headshot finish. Intensity: {S}. The skin is neutral and natural with full texture. Remove oily shine and temporary blemishes. Slightly brighten the eyes. Clean any yellow cast from the teeth, which stay a natural ivory. Remove stray hairs that cross the face. No glamour effect and no makeup are added. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable",
   "light and natural",
   "moderate, clearly clean",
   "pronounced, very clean",
   "strong, flawless but fully textured"
  ],
  "def": 2
 },
 {
  "id": "look_regard_net",
  "fam": "Looks",
  "name": "Regard net",
  "hint": "Seulement les yeux : blanc nettoyé, iris détaillé, cils et sourcils nets.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Enhance only the person's eyes and eye area. Intensity: {S}. Clean redness and small veins from the whites of the eyes, which stay a natural off-white. Sharpen the detail of the iris and deepen its own colour. Reinforce the catchlights that already exist, in the same place. Define the lashes and tidy the eyebrows in their own shape. Reduce the dark circles. The size, shape, opening and direction of the eyes stay exactly the same, and the iris colour stays the same. The rest of the face is untouched. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable",
   "light and natural",
   "moderate, clearly brighter eyes",
   "pronounced, striking eyes",
   "strong, very striking eyes that still look real"
  ],
  "def": 2
 },
 {
  "id": "look_maquillage_jour",
  "fam": "Looks",
  "name": "Maquillage jour",
  "hint": "Maquillage léger de journée, comme posé par une maquilleuse, accordé à la carnation.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Apply daytime makeup to the person, as done by a professional makeup artist for this exact complexion. Intensity: {S}. Complexion: even, with a foundation that matches the person's own skin colour exactly. Cheeks: a soft blush in a warm tone suited to the complexion. Eyes: neutral matte eyeshadow, natural mascara, groomed eyebrows in their own shape. Lips: a tinted nude or soft rosy-brown colour following the natural lip line. If the person already wears makeup, keep its colours and simply refine it. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "sheer, almost bare skin",
   "light and natural",
   "moderate, clearly made up",
   "pronounced, full daytime makeup",
   "strong, full-coverage makeup with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_maquillage_soiree",
  "fam": "Looks",
  "name": "Maquillage soirée",
  "hint": "Maquillage du soir : regard fumé bronze, cils fournis, lèvres profondes.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Apply evening makeup to the person, as done by a professional makeup artist for this exact complexion. Intensity: {S}. Complexion: even, with a foundation that matches the person's own skin colour exactly. Eyes: a soft smoky eye in brown and bronze tones, a thin liner, fuller defined lashes, groomed eyebrows in their own shape. Cheekbones: a sculpted highlight that follows the existing light. Lips: a deeper satin colour, deep berry or classic red suited to the complexion, following the natural lip line. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "sheer, a hint of evening makeup",
   "light, elegant",
   "moderate, clearly made up",
   "pronounced, full evening makeup",
   "strong, dramatic evening makeup with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "look_eclat_rosee",
  "fam": "Looks",
  "name": "Éclat rosée",
  "hint": "Peau hydratée et lumineuse : reflets doux sur pommettes et arête du nez, sans effet gras.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's skin a dewy, hydrated glow. Intensity: {S}. Add soft moist highlights on the cheekbones, the bridge of the nose, the cupid's bow and the brow bone, following the existing light direction. The centre of the forehead and the chin stay satin. The skin stays evenly toned and fully textured, and reads as healthy and moisturised. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, a hint of glow",
   "light and natural",
   "moderate, clearly dewy",
   "pronounced, glossy dewy skin",
   "strong, glass-skin glow with pores still visible"
  ],
  "def": 2
 },
 {
  "id": "look_ceremonie",
  "fam": "Looks",
  "name": "Cérémonie",
  "hint": "Pour dot, mariage coutumier et grandes occasions : teint lumineux et doré, tenue et parure intactes.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person an elegant ceremony finish for a formal portrait. Intensity: {S}. Skin: luminous and even with visible texture, shine controlled to a satin sheen. Cheekbones: a warm golden glow within the person's own skin colour. Eyes: bright and rested, eyebrows neat in their own shape. Lips: softly defined in a natural tone. Keep the head wrap, the traditional outfit, the fabric pattern, the beads and every piece of jewellery strictly identical, motif for motif. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "very light, barely noticeable",
   "light and natural",
   "moderate, clearly luminous",
   "pronounced, festive glow",
   "strong, full ceremonial glam with skin texture still visible"
  ],
  "def": 2
 },
 {
  "id": "peau_nette",
  "fam": "Peau",
  "name": "Peau nette",
  "hint": "Retire boutons et petites imperfections en gardant le grain de peau.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Clean the person's skin like a professional retoucher. Scope: {S}. Remove temporary blemishes only: pimples, blackheads, small spots, scratches, redness and shaving irritation. Even small tonal irregularities with dodge-and-burn style retouching. The skin surface is not smoothed, blurred or softened: pores, fine lines and fine facial hair remain clearly visible. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks, birthmarks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the few most visible blemishes",
   "the clearly visible blemishes",
   "all visible blemishes and redness",
   "all blemishes, redness and small tonal patches",
   "every temporary blemish and tonal irregularity, with the skin still fully textured"
  ],
  "def": 2
 },
 {
  "id": "peau_sueur",
  "fam": "Peau",
  "name": "Sueur",
  "hint": "Enlève les perles et traces de transpiration sans matifier la peau.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the sweat from the person's skin. Scope: {S}. Where sweat is removed, rebuild the natural texture and the true colour of the surrounding skin. The soft natural highlights that give the face its volume stay in place. The skin ends up dry and clean, neither powdered nor flat. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the distinct sweat beads and drops",
   "the sweat beads, the drops and the wet streaks they leave",
   "all sweat beads, drops and streaks, and the wet sheen around them on the face",
   "all sweat beads, drops, streaks and wet sheen on the face and neck",
   "every trace of sweat and wetness on all visible skin: face, neck, chest and arms"
  ],
  "def": 3
 },
 {
  "id": "peau_brillance",
  "fam": "Peau",
  "name": "Brillance",
  "hint": "Calme la brillance du front, du nez et du menton en gardant le relief du visage.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Reduce the oily shine on the person's skin. Scope: {S}. Rebuild the skin texture and the true skin colour inside the hot spots, using the skin right beside them as the reference. The soft highlights that give the face its volume stay visible and warm. The skin reads as satin and healthy, with its full depth of colour. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the brightest blown-out hot spots, reduced by about a quarter",
   "the hot spots on the forehead and nose, reduced by about half",
   "the shine on the forehead, nose, cheeks and chin, reduced by about two thirds",
   "all shine on the face, down to a soft satin sheen",
   "all shine on the face and neck, down to an even satin finish with the volume highlights still present"
  ],
  "def": 2
 },
 {
  "id": "peau_teint_unifie",
  "fam": "Peau",
  "name": "Teint unifié",
  "hint": "Harmonise rougeurs, taches et zones plus sombres vers la couleur propre de la personne, sans éclaircir.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Even the person's skin tone. Scope: {S}. Blend patches of redness, darker or lighter areas, tan lines and hyperpigmentation toward the person's own dominant skin colour, taken from the cheeks and forehead. The overall skin colour stays exactly as dark and as warm as in the original, and no area ends up lighter than the skin around it. The natural shading that gives the face and body their volume stays. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the strongest red or dark patches, softened by about a quarter",
   "the visible patches, softened by about half",
   "all visible patches, largely blended",
   "all patches blended, and face and neck matched to each other",
   "all patches blended, and face, neck and visible body skin matched to each other, with natural shading kept"
  ],
  "def": 2
 },
 {
  "id": "peau_cernes_poches",
  "fam": "Peau",
  "name": "Cernes et poches",
  "hint": "Atténue cernes et poches sous les yeux en gardant le pli naturel de la paupière.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Reduce the under-eye bags and dark circles of the person. Amount: {S}. Keep the natural lower-eyelid crease, the lashes and the skin texture under the eyes. The under-eye area ends up close to the colour of the cheek skin and never lighter than it. The eyes themselves are untouched: same size, shape, opening and direction. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "by about 20%, barely noticeable",
   "by about 40%",
   "by about 60%",
   "by about 80%, a faint natural shadow remains",
   "almost completely, with the lower-eyelid crease still present"
  ],
  "def": 2
 },
 {
  "id": "peau_rides",
  "fam": "Peau",
  "name": "Rides adoucies",
  "hint": "Adoucit les rides sans les effacer : la personne garde son âge, en plus reposée.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Soften the wrinkles on the person's face: forehead lines, frown lines, crow's feet, nasolabial folds and marionette lines. Amount: {S}. Every line stays present and in the same place, only shallower. The person looks the same age, simply well rested. The face volume, the cheeks and the jawline are not lifted or reshaped. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "each line softened by about 15%",
   "each line softened by about 30%",
   "each line softened by about 45%",
   "each line softened by about 60%",
   "each line softened by about 75%, none erased"
  ],
  "def": 2
 },
 {
  "id": "peau_boutons_rasage",
  "fam": "Peau",
  "name": "Boutons de rasage",
  "hint": "Retire boutons de rasage et poils incarnés sur la barbe, le cou et la nuque.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the razor bumps, ingrown-hair spots and shaving irritation from the beard area, the neck and the nape. Scope: {S}. The beard, moustache and stubble hairs stay exactly as they are. Where bumps are removed, rebuild the natural skin texture and colour; the dark marks they leave are blended toward the surrounding skin colour, never lighter than it. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the few largest bumps",
   "the clearly visible bumps",
   "all visible bumps and red irritation",
   "all bumps, irritation and the dark marks they left, softened",
   "all bumps, irritation and dark marks, for clean even skin that is still textured"
  ],
  "def": 3
 },
 {
  "id": "peau_corps",
  "fam": "Peau",
  "name": "Peau du corps",
  "hint": "Nettoie cou, décolleté, bras, mains et jambes : boutons, griffures, marques de vêtement.",
  "zone": "peau",
  "prompt": "This is a retouch of the same photograph, not a new image. Clean the visible body skin of the person: neck, chest, shoulders, arms, hands and legs. Scope: {S}. Remove temporary marks only: pimples, scratches, insect bites, small bruises, pressure marks left by clothing and small dry or ashy patches. Tattoos, scars, stretch marks, moles and birthmarks stay exactly as they are. The body keeps exactly the same shape, size and outline. Keep the person's identity, facial features, expression and apparent age exactly as in the original. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture, and the fine body hair. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the few most visible marks",
   "the clearly visible marks",
   "all visible temporary marks",
   "all temporary marks and dry or ashy patches",
   "all temporary marks and patches, with an even, still textured skin"
  ],
  "def": 2
 },
 {
  "id": "cheveux_meches_rebelles",
  "fam": "Cheveux et barbe",
  "name": "Mèches rebelles",
  "hint": "Retire les cheveux qui dépassent, sans toucher à la coiffure ni aux bijoux.",
  "zone": "coiffure",
  "prompt": "This is a retouch of the same photograph, not a new image. Tidy the person's hair by removing stray hairs and flyaways. Scope: {S}. This covers the hairs that stand out from the outline of the hairstyle and those crossing the face, ears and neck. Behind each removed hair, rebuild the background with its original colour, gradient and texture, with crisp edges. The hairstyle itself is identical: same shape, volume, length, parting, colour and natural texture. Coils stay coils; braids, twists and locs keep every strand in place. Baby hairs and styled edges stay. Earrings, necklaces, glasses and hair accessories stay intact. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the longest isolated stray hairs",
   "the clearly visible flyaways, leaving a few fine ones for a natural look",
   "most flyaways around the outline and on the face",
   "nearly all flyaways, leaving a soft natural outline",
   "all flyaways, for a perfectly clean outline"
  ],
  "def": 2
 },
 {
  "id": "cheveux_frisottis",
  "fam": "Cheveux et barbe",
  "name": "Frisottis",
  "hint": "Lisse le duvet de petits cheveux cassés sur les tresses, vanilles, locks et raies.",
  "zone": "coiffure",
  "prompt": "This is a retouch of the same photograph, not a new image. Smooth the frizz on the person's hair: the fuzzy halo of short broken hairs on the surface of the hair, along braids, twists and locs, and along the partings. Amount: {S}. The natural curl and coil pattern stays exactly as it is; the hair is not straightened, relaxed or loosened. The hairstyle is identical: same shape, volume, length, parting, colour and number of braids, twists or locs, each in the same place. Scalp partings stay clean and at the same position. Hair accessories, beads and jewellery stay intact. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the most visible frizz, softened by about a quarter",
   "about half of the frizz",
   "most of the frizz",
   "nearly all the frizz, braids and partings look freshly done",
   "all the frizz, for a just-out-of-the-salon finish"
  ],
  "def": 2
 },
 {
  "id": "cheveux_brillance",
  "fam": "Cheveux et barbe",
  "name": "Brillance des cheveux",
  "hint": "Cheveux hydratés et brillants, sans effet mouillé ni gras.",
  "zone": "cheveux",
  "prompt": "This is a retouch of the same photograph, not a new image. Add a healthy shine to the person's hair. Amount: {S}. The highlights follow the existing light direction and the shape of the curls, coils, braids or locs. The hair looks moisturised and well cared for. The darkest hair keeps visible detail. The hairstyle is identical: same shape, volume, length, parting, colour and texture, every strand in the same place. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "a hint of sheen",
   "a light natural sheen",
   "a clear healthy shine",
   "a glossy salon shine",
   "a strong glossy shine that still looks like real hair"
  ],
  "def": 2
 },
 {
  "id": "cheveux_volume",
  "fam": "Cheveux et barbe",
  "name": "Volume",
  "hint": "Plus de matière et de densité dans la même coiffure ; zones clairsemées comblées.",
  "zone": "coiffure",
  "prompt": "This is a retouch of the same photograph, not a new image. Give the person's hair more volume and fullness, within the same hairstyle. Amount: {S}. Fill thin or sparse areas with hair of the same colour and texture so the scalp shows less. The hairline, the parting, the length, the colour and the natural texture stay the same; coils stay coils, and braids, twists and locs keep their number and position. The head keeps the same size and position. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "slightly, the outline about 3% fuller",
   "lightly, the outline about 6% fuller",
   "moderately, the outline about 10% fuller",
   "clearly, the outline about 15% fuller",
   "strongly, the outline about 20% fuller, still the same hairstyle"
  ],
  "def": 2
 },
 {
  "id": "cheveux_couleur",
  "fam": "Cheveux et barbe",
  "name": "Couleur des cheveux",
  "hint": "Change seulement la couleur ; la coiffure reste identique mèche pour mèche.",
  "zone": "cheveux",
  "prompt": "This is a retouch of the same photograph, not a new image. Change only the colour of the person's hair to {COLOR}, applied {S}. The hairstyle is not modified: every strand, braid, curl and coil stays in the same position, with the same shape, length, volume, parting and texture. The natural variation of light and shadow in the hair stays, so the result looks like a real salon colour under the same light. The eyebrows, lashes and beard keep their original colour. Hair accessories, beads and jewellery keep their colour. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: the hair colour is {COLOR}, and the hairstyle is identical to the original.",
  "levels": [
   "as a subtle tint visible only in the highlights",
   "as a soft tone on the lengths and ends, with the natural root colour kept",
   "as an even full colour with slightly darker roots",
   "as a full, saturated colour from roots to ends",
   "as a vivid, intense colour from roots to ends"
  ],
  "def": 3,
  "colors": [
   [
    "Noir naturel",
    "natural soft black (level 1B, about #1A1512) with detail visible in the shadows"
   ],
   [
    "Brun foncé",
    "dark brown (level 3, neutral-warm, about #2B1D16)"
   ],
   [
    "Châtain",
    "chestnut brown (level 5, warm, about #4A2F22)"
   ],
   [
    "Caramel",
    "caramel brown (level 6, golden, about #7A5230)"
   ],
   [
    "Blond miel",
    "honey blond (level 8, warm golden, about #B58A4B)"
   ],
   [
    "Cuivré",
    "copper (warm red-orange, about #8E4A22)"
   ],
   [
    "Bordeaux",
    "burgundy (deep wine red, about #4E1620)"
   ],
   [
    "Gris argenté",
    "silver grey (cool, about #9A9A9E)"
   ]
  ]
 },
 {
  "id": "cheveux_couvrir_blancs",
  "fam": "Cheveux et barbe",
  "name": "Couvrir les cheveux blancs",
  "hint": "Recolore les cheveux blancs à la couleur naturelle de la personne, cheveux et barbe.",
  "zone": "cheveux",
  "prompt": "This is a retouch of the same photograph, not a new image. Cover the grey and white hairs of the person, on the head and in the beard, by recolouring them to the person's own natural hair colour visible in the rest of the hair. Coverage: {S}. Only the colour of those hairs changes. The hairstyle and the beard are identical: same shape, length, volume, density, parting and texture, every hair in the same place. The result looks like natural hair under the same light, with normal variation between strands. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "about one quarter of the grey hairs, a natural salt-and-pepper look remains",
   "about half of the grey hairs",
   "about three quarters of the grey hairs, a few remain at the temples",
   "nearly all grey hairs",
   "all grey and white hairs"
  ],
  "def": 3
 },
 {
  "id": "cheveux_bordures",
  "fam": "Cheveux et barbe",
  "name": "Bordures nettes",
  "hint": "Nettoie la ligne frontale, les tempes et la nuque, sans déplacer l'implantation.",
  "zone": "coiffure",
  "prompt": "This is a retouch of the same photograph, not a new image. Tidy the edges of the person's hair along the forehead, the temples, around the ears and at the nape. Amount: {S}. Remove the stray short hairs outside the natural edge and make the edge clean and even. Fill small sparse gaps right along the edge with fine hairs of the same colour and texture. The hairline stays at exactly the same position and keeps its own shape; the forehead keeps the same height. The rest of the hairstyle is identical. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the most visible stray hairs at the edge",
   "a light clean-up, natural edge",
   "a clear clean-up, neat edge",
   "a sharp, freshly groomed edge",
   "a very sharp, barber-fresh or freshly laid edge"
  ],
  "def": 2
 },
 {
  "id": "barbe_contours",
  "fam": "Cheveux et barbe",
  "name": "Barbe nette",
  "hint": "Contours de barbe et de moustache propres, densité égalisée, sans changer le style.",
  "zone": "visage",
  "prompt": "This is a retouch of the same photograph, not a new image. Tidy the man's beard and moustache. Amount: {S}. Make the cheek line and the neckline clean, remove the stray hairs outside the beard outline, and even the density slightly in patchy areas with hairs of the existing colour. The beard and moustache keep their length, shape, style and colour, grey hairs included. Clean-shaven areas stay clean-shaven, and no beard appears where there is none. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin, and do not grey or redden it. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the stray hairs outside the outline",
   "a light clean-up of the outline",
   "a clean outline and slightly evened density",
   "a sharp outline and evened density",
   "a very sharp, barber-fresh outline and full even density"
  ],
  "def": 2
 },
 {
  "id": "coif_box_braids_longues",
  "fam": "Coiffures",
  "name": "Box braids longues",
  "hint": "Tresses carrées moyennes, raie au milieu, jusqu'au milieu du dos.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to long medium box braids: about 60 to 70 individual three-strand braids, each about 8 mm wide, with neat square partings on the scalp and a centre part, smooth and uniform from root to sealed tip, hanging straight down to the middle of the back, with a few braids resting in front of each shoulder. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_box_braids_carre",
  "fam": "Coiffures",
  "name": "Box braids au carré",
  "hint": "Tresses carrées coupées droit entre la mâchoire et les épaules.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a box-braid bob: medium box braids about 8 mm wide with neat square partings and a centre part, all cut to one even length between the jawline and the top of the shoulders, with neatly sealed blunt tips, framing both sides of the face. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_cornrows_arriere",
  "fam": "Coiffures",
  "name": "Nattes collées vers l'arrière",
  "hint": "8 à 10 nattes collées droites, du front à la nuque. Femme ou homme.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to straight-back cornrows: 8 to 10 neat cornrow braids lying flat against the scalp, running parallel from the front hairline straight back to the nape, each about 1.5 cm wide, with clean straight partings between them, ending in short braided tails of about 5 cm at the nape. The ears are fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_tresses_peules",
  "fam": "Coiffures",
  "name": "Tresses peules",
  "hint": "Natte centrale, nattes latérales ramenées vers les tempes, tresses fines tombantes et bagues dorées.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to Fulani braids: one cornrow running down the centre of the head from the front hairline to the crown; three cornrows on each side braided forward toward the temples, each ending as one thin braid hanging in front of the ear down to the collarbone; the back of the hair in thin box braids falling to chest length. Two small smooth gold cuff beads sit on the front braid on each side, at jaw level. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_afro_rond",
  "fam": "Coiffures",
  "name": "Afro rond",
  "hint": "Afro moyen bien rond, 8 à 10 cm de cheveux crépus tout autour.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a medium round afro: tightly coiled natural hair picked out into an even rounded shape, with about 8 to 10 cm of hair all around the head, a soft matte texture with individual coils visible at the outline, and no parting. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_twa",
  "fam": "Coiffures",
  "name": "Afro très court (TWA)",
  "hint": "Cheveux crépus de 1 à 2 cm qui suivent la forme de la tête.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a very short natural afro: tightly coiled natural hair about 1 to 2 cm long everywhere, closely following the shape of the skull, with small defined coils and a soft natural hairline. The ears are fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_vanilles",
  "fam": "Coiffures",
  "name": "Vanilles",
  "hint": "Torsades à deux brins, moyennes, aux épaules.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to medium two-strand twists: about 50 to 60 rope-like twists, each about 1 cm wide, with neat partings and a centre part, smooth and uniform, falling to the top of the shoulders, with the tips lightly curled. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_locks_epaules",
  "fam": "Coiffures",
  "name": "Locks aux épaules",
  "hint": "Locks mûres de l'épaisseur d'un crayon, racines nettes, aux épaules.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to shoulder-length locs: about 60 to 80 mature cylindrical locs, each about 8 mm thick, with neat partings and tidy retwisted roots, a matte, slightly textured surface, falling freely to the shoulders from a centre part. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_chignon_bas",
  "fam": "Coiffures",
  "name": "Chignon bas plaqué",
  "hint": "Cheveux lissés, raie au milieu, chignon rond sur la nuque.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a sleek low bun: hair smoothed flat and glossy against the head with a clean centre part, drawn back behind the ears, and gathered at the nape into one neat round bun about 8 cm wide; the edges along the hairline are laid smooth in small soft swoops, and there are no loose strands. The ears are fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_afro_puff",
  "fam": "Coiffures",
  "name": "Afro puff haut",
  "hint": "Cheveux tirés vers le haut, grosse boule crépue sur le sommet de la tête.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a high puff: natural hair brushed smooth and tight upward from the hairline and the nape, gathered at the crown into a single large round puff of tightly coiled hair about 15 cm wide; the sides are sleek, the edges laid, the ears fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_silk_press",
  "fam": "Coiffures",
  "name": "Silk press",
  "hint": "Cheveux naturels lissés brillants, raie au milieu, sous les clavicules.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a silk press: natural hair pressed straight and glossy, with light movement and body, a centre part, lengths falling smoothly to just below the collarbones, ends curved slightly inward, and healthy natural volume at the roots. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_carre_lisse",
  "fam": "Coiffures",
  "name": "Carré lisse",
  "hint": "Carré droit et brillant à hauteur de mâchoire, raie au milieu.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a sleek blunt bob: straight glossy hair with a centre part, cut in one sharp even line at jaw level, the same length all around, framing both sides of the face, the ends turned very slightly inward. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, cheeks and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_ondule_long",
  "fam": "Coiffures",
  "name": "Ondulé long",
  "hint": "Longues ondulations souples façon perruque lace-front, raie au milieu, jusqu'à la poitrine.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to long body-wave hair: a centre part with a natural-looking hairline, hair smooth at the roots, then falling in large, soft, regular S-shaped waves from cheekbone level down to the middle of the chest, glossy, with full even density down to the ends, resting in front of both shoulders. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead, neck and shoulders. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_pixie",
  "fam": "Coiffures",
  "name": "Coupe courte effilée",
  "hint": "Côtés et nuque très courts, boucles souples de 4 à 5 cm sur le dessus.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a short tapered pixie cut: the sides and nape cut very short, about 1 cm, and neatly tapered; soft defined curls about 4 to 5 cm long on top, swept slightly forward and toward the left side of the frame; a neat hairline. The ears are fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_queue_haute",
  "fam": "Coiffures",
  "name": "Queue de cheval haute",
  "hint": "Cheveux plaqués, longue queue lisse attachée au sommet de la tête.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to a sleek high ponytail: hair brushed smooth and glossy tight to the head with no parting, gathered at the crown, the base wrapped by a strand of hair, with a long, straight, glossy ponytail falling down the back to between the shoulder blades; the edges are laid and the ears fully visible. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_tresses_chignon_haut",
  "fam": "Coiffures",
  "name": "Tresses en chignon haut",
  "hint": "Box braids rassemblées en un gros chignon sur le dessus de la tête.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the person's hairstyle to box braids in a high bun: medium box braids about 8 mm wide with neat square partings, all drawn upward and wound into one large neat bun on top of the head, about 12 cm wide; tidy edges, neck and ears clear. The hair keeps the person's current hair colour. The new hairstyle fits the real size and shape of the head, starts at the person's own hairline and is lit by the same light as the photo, with natural matching shadows on the forehead and neck. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_degrade_bas",
  "fam": "Coiffures",
  "name": "Homme : dégradé bas",
  "hint": "Afro court de 2 cm sur le dessus, dégradé bas aux oreilles, contours tracés.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to a low fade with a short afro top: tightly coiled hair about 1.5 to 2 cm long on top, evenly shaped; the sides and back faded smoothly from that length down to skin, the fade starting low, just above the ears and at the nape; a sharp, straight line-up along the forehead and temples that follows his own hairline; clean edges around the ears. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_degrade_haut_twists",
  "fam": "Coiffures",
  "name": "Homme : dégradé haut et twists",
  "hint": "Petites torsades de 3 cm sur le dessus, côtés à blanc dégradés haut.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to a high skin fade with a sponge-twist top: small defined coil twists about 3 cm long covering the top of the head; the sides and back shaved to skin from the temples down, blended into the top over a short transition high on the head; a crisp line-up at the forehead and temples that follows his own hairline. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_waves",
  "fam": "Coiffures",
  "name": "Homme : waves 360",
  "hint": "Cheveux très courts brossés en vagues régulières tout autour de la tête.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to 360 waves: very short hair, about 4 mm long, brushed into regular ripples that radiate from the crown all around the head, with a soft natural sheen; a low taper at the temples and the nape; a crisp straight line-up at the forehead and temples that follows his own hairline. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_afro_court",
  "fam": "Coiffures",
  "name": "Homme : afro court tracé",
  "hint": "Afro régulier de 2 à 3 cm, sans dégradé, contours tracés.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to a short even afro with a line-up: tightly coiled hair about 2 to 3 cm long all over the head, in a neat rounded shape of even length, with a crisp straight line-up at the forehead and temples that follows his own hairline, and clean edges around the ears and at the nape. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_ras",
  "fam": "Coiffures",
  "name": "Homme : coupe rase",
  "hint": "Tondeuse à 2 mm partout, contours nets.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to a buzz cut: hair clipped very short and even, about 2 mm long all over the head, showing the natural shape of the skull, with a clean line-up at the forehead and temples that follows his own hairline, and a neat tapered nape. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "coif_h_locks_courtes",
  "fam": "Coiffures",
  "name": "Homme : locks courtes dégradées",
  "hint": "Locks fines de 6 à 8 cm sur le dessus, côtés et nuque dégradés.",
  "zone": "coiffure",
  "prompt": "This is an edit of the same photograph, not a new image. Change only the man's hairstyle to short locs with a taper fade: about 40 thin locs on the top of the head, each about 6 mm thick and 6 to 8 cm long, falling loosely forward and to the sides; the sides and back in a mid taper fade down to skin at the ears and the nape; a clean line-up at the forehead that follows his own hairline. The hair keeps the person's current hair colour. The beard stays exactly as it is. The new hairstyle fits the real size and shape of the head and is lit by the same light as the photo, with natural matching shadows on the forehead. Where the previous hair was, the ears, neck, clothing and background appear as they naturally would, the background keeping its colour and gradient. Keep the face exactly as in the original: identity, facial features, eyebrows, expression and apparent age. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the head size and position, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else. Final check: same face, same skin tone, new hairstyle exactly as described."
 },
 {
  "id": "acc_chaine_or",
  "fam": "Accessoires",
  "name": "Chaîne en or",
  "hint": "Ajoute une chaîne en or autour du cou ; le niveau règle l'épaisseur et la longueur.",
  "zone": "buste",
  "prompt": "This is an edit of the same photograph, not a new image. Add one necklace to the person: an 18-karat yellow gold {S}. The chain is real metal at true physical scale relative to the person's neck. It follows the curve of the neck and collarbones in the perspective of the photo, passes under the collar and behind the hair where they overlap it, catches the same light as the photo with small matching highlights, and casts a thin soft contact shadow on the skin or fabric. It is the only object added; existing jewellery stays. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "cable chain 1 mm thick and 40 cm long, sitting at the base of the neck",
   "cable chain 1.5 mm thick and 45 cm long, resting on the collarbones",
   "curb chain 2.5 mm thick and 50 cm long, resting just below the collarbones",
   "curb chain 4 mm thick and 55 cm long, lying on the upper chest",
   "Cuban link chain 6 mm thick and 60 cm long, lying on the chest"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "acc_pendentif",
  "fam": "Accessoires",
  "name": "Pendentif",
  "hint": "Fine chaîne en or avec un pendentif centré ; le niveau choisit le pendentif.",
  "zone": "buste",
  "prompt": "This is an edit of the same photograph, not a new image. Add one necklace to the person: an 18-karat yellow gold cable chain 1 mm thick and 45 cm long, carrying {S}, hanging centred about 3 cm below the hollow of the neck. The pendant has smooth surfaces with no engraving, no symbol and no lettering. The necklace is real metal at true physical scale relative to the person's neck. It follows the curve of the neck and collarbones in the perspective of the photo, passes under the collar and behind the hair where they overlap it, catches the same light as the photo with small matching highlights, and casts a thin soft contact shadow on the skin or fabric. It is the only object added; existing jewellery stays. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "one plain round gold disc 8 mm wide",
   "one plain round gold disc 12 mm wide",
   "one round brilliant-cut clear stone 5 mm wide in a gold claw setting",
   "one polished gold teardrop 15 mm high",
   "one plain round gold medallion 20 mm wide"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "acc_collier_perles",
  "fam": "Accessoires",
  "name": "Collier de perles",
  "hint": "Rang de perles blanches au ras du cou ; le niveau règle la taille des perles.",
  "zone": "buste",
  "prompt": "This is an edit of the same photograph, not a new image. Add one necklace to the person: {S}, round white cultured pearls of equal size with a soft satin lustre, strung touching each other. The necklace is at true physical scale relative to the person's neck. It follows the curve of the neck and collarbones in the perspective of the photo, passes under the collar and behind the hair where they overlap it, catches the same light as the photo with one small soft highlight on each pearl, and casts a thin soft contact shadow on the skin or fabric. It is the only object added; existing jewellery stays. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "a single strand 40 cm long of 6 mm pearls, at the base of the neck",
   "a single strand 43 cm long of 7 mm pearls",
   "a single strand 45 cm long of 8 mm pearls, resting on the collarbones",
   "a single strand 50 cm long of 9 mm pearls",
   "a double strand, 43 cm and 48 cm long, of 8 mm pearls"
  ],
  "def": 3,
  "variant": true
 },
 {
  "id": "acc_puces_oreilles",
  "fam": "Accessoires",
  "name": "Puces d'oreilles",
  "hint": "Petites boucles sur le lobe (or, brillant ou perle), seulement sur les oreilles visibles.",
  "zone": "visage",
  "prompt": "This is an edit of the same photograph, not a new image. Add one pair of stud earrings to the person: {S}, one centred on each visible earlobe. An ear that is hidden by hair or outside the frame receives nothing. Each stud is at true physical scale relative to the ear, drawn in the perspective of the head, lit by the same light as the photo with one small matching highlight, with a thin soft contact shadow on the lobe. The studs are the only objects added; existing jewellery stays. The ears keep their exact shape. Keep the person exactly as in the original: identity, facial features, expression, apparent age, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "plain 18-karat yellow gold balls 3 mm wide",
   "plain 18-karat yellow gold balls 5 mm wide",
   "round brilliant-cut clear stones 5 mm wide in gold claw settings",
   "round white pearls 7 mm wide on gold posts",
   "round brilliant-cut clear stones 8 mm wide in gold claw settings"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "acc_creoles",
  "fam": "Accessoires",
  "name": "Créoles",
  "hint": "Anneaux dorés aux oreilles ; le niveau règle le diamètre.",
  "zone": "visage",
  "prompt": "This is an edit of the same photograph, not a new image. Add one pair of hoop earrings to the person: polished 18-karat yellow gold round hoops, {S}, one hanging vertically from each visible earlobe. An ear that is hidden by hair or outside the frame receives nothing. Each hoop is at true physical scale relative to the ear, drawn in the perspective of the head so that it appears as an ellipse when the head is turned, partly hidden by hair, braids or the jaw where they pass in front of it, lit by the same light as the photo with matching highlights, with a soft shadow on the neck where the light requires it. The hoops are the only objects added; existing jewellery stays. The ears keep their exact shape. Keep the person exactly as in the original: identity, facial features, expression, apparent age, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "15 mm in diameter with a 2 mm tube",
   "25 mm in diameter with a 2 mm tube",
   "40 mm in diameter with a 2.5 mm tube",
   "55 mm in diameter with a 3 mm tube",
   "70 mm in diameter with a 3 mm tube"
  ],
  "def": 3,
  "variant": true
 },
 {
  "id": "acc_lunettes",
  "fam": "Accessoires",
  "name": "Lunettes de vue",
  "hint": "Ajoute des lunettes à verres clairs sans reflets ; le niveau choisit la monture.",
  "zone": "visage",
  "prompt": "This is an edit of the same photograph, not a new image. Add one pair of prescription-style glasses to the person: {S}, with clear untinted lenses. The frame is as wide as the face at the temples, sits level on the bridge of the nose, and its arms run back over the ears, passing under the hair. The lenses show no glare, no reflection and no magnification: the eyes behind them are fully visible and exactly as in the original, with the same size, shape, opening, direction and catchlights. The frame is lit by the same light as the photo and casts a thin soft shadow on the nose and cheeks where the light requires it. The glasses are the only object added. Keep the person's identity and facial features exactly as in the original: the shape and size of the eyes, nose, lips, jaw and face outline, the eyebrow shape, the hairline, the apparent age and the expression. Keep the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture. Keep moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "thin round gold metal frames",
   "thin rectangular black metal frames",
   "classic rectangular black acetate frames",
   "round tortoiseshell acetate frames",
   "black acetate cat-eye frames"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "acc_pochette",
  "fam": "Accessoires",
  "name": "Pochette de costume",
  "hint": "Pochette blanche dans la poche poitrine de la veste ; le niveau choisit le pliage.",
  "zone": "vetements",
  "prompt": "This is an edit of the same photograph, not a new image. Add a pocket square in the breast pocket of the person's jacket: a white cotton-linen pocket square (pure neutral white, about #F7FBF5), {S}. It sits inside the existing pocket, follows the angle and the perspective of the pocket opening, shows the fine weave of the fabric, is lit by the same light as the photo and casts a thin soft shadow on the jacket. It is the only object added. The jacket keeps its cut, colour, fabric, lapels, buttons and every fold exactly as in the original. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "in a flat presidential fold showing a straight band 1 cm high",
   "in a flat presidential fold showing a straight band 1.5 cm high",
   "in a one-point fold showing a single point 3 cm high",
   "in a two-point fold showing two points 3 cm high",
   "in a soft puff fold showing a rounded puff 4 cm high"
  ],
  "def": 1,
  "variant": true
 },
 {
  "id": "acc_cravate",
  "fam": "Accessoires",
  "name": "Cravate",
  "hint": "Ajoute une cravate unie en soie sur une chemise à col ; couleur au choix.",
  "zone": "vetements",
  "prompt": "This is an edit of the same photograph, not a new image. Add a necktie to the person: a plain silk twill tie in {COLOR}, 8 cm wide at its widest point, tied in a neat four-in-hand knot with one dimple, the knot sitting snug at the top of the shirt collar, the tie hanging straight down the centre of the shirt and passing under the jacket where the jacket covers it. The shirt collar is closed around the knot. The tie follows the perspective and the pose of the torso, shows the fine diagonal weave of silk twill, is lit by the same light as the photo and casts a thin soft shadow on the shirt. The tie carries no pattern, no logo and no lettering. It is the only object added. The shirt and jacket keep their colour, fabric and cut. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "colors": [
   [
    "Bleu marine",
    "navy blue (about #1F2A44)"
   ],
   [
    "Bordeaux",
    "burgundy (about #5E1B26)"
   ],
   [
    "Noir",
    "black (about #111111)"
   ],
   [
    "Vert sapin",
    "forest green (about #1F3D2B)"
   ],
   [
    "Gris perle",
    "pearl grey (about #A9ABAE)"
   ],
   [
    "Or",
    "old gold (about #B08D3C)"
   ]
  ]
 },
 {
  "id": "acc_noeud_papillon",
  "fam": "Accessoires",
  "name": "Nœud papillon",
  "hint": "Ajoute un nœud papillon en satin de soie sur une chemise à col fermé ; couleur au choix.",
  "zone": "vetements",
  "prompt": "This is an edit of the same photograph, not a new image. Add a bow tie to the person: a silk satin bow tie in {COLOR}, in a classic butterfly shape about 11 cm wide and 6 cm high, centred at the top of the closed shirt collar, with its band passing under the collar. It follows the perspective and the tilt of the collar, shows the soft sheen of silk satin, is lit by the same light as the photo and casts a thin soft shadow on the shirt. It carries no pattern, no logo and no lettering. It is the only object added. The shirt and jacket keep their colour, fabric and cut. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "colors": [
   [
    "Noir",
    "black (about #111111)"
   ],
   [
    "Bordeaux",
    "burgundy (about #5E1B26)"
   ],
   [
    "Bleu marine",
    "navy blue (about #1F2A44)"
   ],
   [
    "Blanc",
    "ivory white (about #F3EFE6)"
   ]
  ]
 },
 {
  "id": "acc_montre",
  "fam": "Accessoires",
  "name": "Montre",
  "hint": "Ajoute une montre sobre au poignet visible ; zone à dessiner sur le poignet.",
  "zone": "personne",
  "prompt": "This is an edit of the same photograph, not a new image. Add one wristwatch to the person, on the wrist that is most visible: {S}. The dial has simple baton hour markers and two hands, with no numerals, no logo and no lettering. The watch is at true physical scale relative to the wrist, wraps around it in the perspective of the arm, sits just above the wrist bone, passes under the shirt cuff where the cuff covers it, is lit by the same light as the photo with small matching highlights, and casts a thin soft contact shadow on the skin. It is the only object added; existing jewellery stays. The hand, the fingers and the arm keep exactly the same shape and position. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "a slim round dress watch with a 36 mm yellow gold case, a white dial and a black leather strap",
   "a round dress watch with a 38 mm steel case, a white dial and a brown leather strap",
   "a round watch with a 40 mm steel case, a black dial and a steel link bracelet",
   "a round watch with a 40 mm yellow gold case, a champagne dial and a gold link bracelet",
   "a round sports watch with a 42 mm steel case, a dark blue dial and a steel link bracelet"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "acc_bracelet",
  "fam": "Accessoires",
  "name": "Bracelet",
  "hint": "Ajoute un jonc ou des joncs dorés au poignet visible ; zone à dessiner sur le poignet.",
  "zone": "personne",
  "prompt": "This is an edit of the same photograph, not a new image. Add a bracelet to the person, on the wrist that is most visible: {S}, in polished 18-karat yellow gold with smooth plain surfaces. The bracelet is at true physical scale relative to the wrist, circles it in the perspective of the arm, rests where gravity places it for this pose, passes under the sleeve where the sleeve covers it, is lit by the same light as the photo with small matching highlights, and casts a thin soft contact shadow on the skin. It is the only object added; existing jewellery stays. The hand, the fingers and the arm keep exactly the same shape and position. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "one round bangle 2 mm thick",
   "one round bangle 4 mm thick",
   "three round bangles 2 mm thick worn together",
   "one flat cuff bangle 10 mm wide",
   "five round bangles 2 mm thick worn together"
  ],
  "def": 2,
  "variant": true
 },
 {
  "id": "vetement_plis",
  "fam": "Vêtements et fond",
  "name": "Plis des vêtements",
  "hint": "Défroisse le vêtement en gardant le tissu, le motif et le tombé de la pose.",
  "zone": "vetements",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the unwanted wrinkles and creases from the person's clothing. Scope: {S}. Keep the natural drape and the folds created by the pose, at the elbows, the waist, the shoulders and where the fabric gathers, as well as the seams, darts, design pleats, hems, buttons, zips and embroidery. The fabric itself stays the same: same weave and texture, same colour and sheen, same printed or woven pattern, with every motif at the same place, the same size and the same colours, continuing naturally across the smoothed areas. Printed text and logos keep their original lettering, letter for letter. The garment keeps its cut, fit and outline, and the body under it keeps the same shape. Keep the person exactly as in the original: identity, facial features, expression, apparent age, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the few sharpest, most distracting creases",
   "the clearly visible creases, about half of the accidental wrinkles",
   "most accidental wrinkles, the garment looks neatly ironed",
   "nearly all accidental wrinkles",
   "all accidental wrinkles, for a freshly pressed look that still drapes naturally"
  ],
  "def": 3
 },
 {
  "id": "vetement_peluches",
  "fam": "Vêtements et fond",
  "name": "Peluches et poussières",
  "hint": "Retire peluches, poussières, fils, poils et pellicules sur les vêtements.",
  "zone": "vetements",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the small foreign particles from the person's clothing. Scope: {S}. Under each removed particle, rebuild the fabric with its own weave, colour, sheen and pattern. Everything that belongs to the garment stays: buttons, stitching, embroidery, sequins, beads, rhinestones, lace and the printed or woven pattern, motif for motif. Printed text and logos keep their original lettering, letter for letter. The garment keeps its cut, folds and outline. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the largest pieces of lint",
   "the clearly visible lint and dust",
   "all visible lint, dust, loose threads and animal hairs",
   "all lint, dust, loose threads, hairs and dandruff on the shoulders",
   "all lint, dust, threads, hairs, dandruff and fabric pilling, for a brand-new look"
  ],
  "def": 3
 },
 {
  "id": "vetement_moire",
  "fam": "Vêtements et fond",
  "name": "Moiré",
  "hint": "Supprime les bandes arc-en-ciel et ondulations parasites sur les tissus fins ou rayés.",
  "zone": "vetements",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the moiré from the person's clothing: the false rainbow colour bands and the wavy interference patterns on finely woven or finely striped fabric. Scope: {S}. Rebuild the real fabric in its place: a fine, regular and continuous weave or stripe, in the true colour of the fabric as seen in the unaffected areas. The garment keeps its cut, folds, seams, buttons, sheen and outline, and its real pattern stays at the same scale and direction. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the false colours, the fabric structure untouched",
   "the false colours and the faint wavy bands",
   "the false colours and all wavy bands",
   "all moiré, with the fine weave rebuilt where it was lost",
   "all moiré on every garment, with the fine weave fully rebuilt"
  ],
  "def": 3
 },
 {
  "id": "vetement_aureoles",
  "fam": "Vêtements et fond",
  "name": "Auréoles de transpiration",
  "hint": "Efface les auréoles et zones humides sous les bras, sur la poitrine, le dos et le col.",
  "zone": "vetements",
  "prompt": "This is a retouch of the same photograph, not a new image. Remove the sweat stains and damp patches from the person's clothing. Scope: {S}. In those areas the fabric takes exactly the colour, brightness, sheen and texture of the dry fabric right beside it, and its weave and pattern continue without a break. The garment keeps its cut, folds, seams and outline, and the natural shadows under the arms stay. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, jewellery, pose, framing, crop, background and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the darkest stain, softened by about half",
   "the stains under the arms",
   "the stains under the arms and on the chest",
   "all stains under the arms, on the chest, the back and the collar",
   "every damp or darker patch on all clothing, including the edges of older dried stains"
  ],
  "def": 3
 },
 {
  "id": "fond_propre",
  "fam": "Vêtements et fond",
  "name": "Fond de studio propre",
  "hint": "Nettoie le fond et le sol : plis, raccords, traces de pas, taches, poussières.",
  "zone": "fond",
  "prompt": "This is a retouch of the same photograph, not a new image. Clean the studio backdrop and the floor. Scope: {S}. The backdrop keeps its exact colour, its brightness, its natural light gradient and falloff, and its own material: paper stays paper, fabric stays fabric, a painted canvas keeps its painted pattern. The shadows cast by the person on the backdrop and on the floor stay exactly as they are. The outline of the person is untouched: every hair, including fine flyaways, and every gap between braids, curls, arms and body stay as in the original, with the cleaned backdrop showing through the gaps. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, shoes, pose, framing, crop and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the stains, dust spots and footprints on the floor",
   "stains, dust, footprints and scuff marks on the floor and the backdrop",
   "all marks, and the creases and wrinkles of the backdrop softened by about half",
   "all marks, creases, wrinkles and visible seams or joins removed",
   "all marks, creases, wrinkles, seams, tape and unevenness removed, for a perfectly even backdrop that keeps its light gradient"
  ],
  "def": 3
 },
 {
  "id": "fond_combler",
  "fam": "Vêtements et fond",
  "name": "Combler le fond",
  "hint": "Prolonge le fond de studio jusqu'aux bords du cadre et retire tout ce qui dépasse.",
  "zone": "fond",
  "prompt": "This is a retouch of the same photograph, not a new image. Extend the studio backdrop so that it fills the whole frame behind and under the person, up to every edge. Scope: {S}. Remove all studio equipment and everything that is neither the backdrop nor the person. The extended backdrop continues the existing one with the same colour, material, texture, light gradient and falloff; the floor continues with the same surface, and the junction between backdrop and floor stays where it is. The shadows cast by the person stay exactly as they are. The outline of the person is untouched, every hair included. Keep the person exactly as in the original: identity, facial features, expression, apparent age, body shape, and the exact skin tone, depth and undertone; do not lighten the skin. Keep visible pores and fine skin texture, moles, freckles, beauty marks and scars. Keep the hair, clothing, jewellery, shoes, furniture the person uses, pose, framing, crop and lighting unchanged. Preserve the source aspect ratio and framing. Change nothing else.",
  "levels": [
   "only the outer edges of the frame where the backdrop ends",
   "the edges of the frame and the corners",
   "every area where the backdrop is missing or interrupted",
   "every missing area, and the floor continued to the bottom edge",
   "every missing area, the floor continued, and the backdrop cleaned of creases and marks at the same time"
  ],
  "def": 3
 }
];

/** La consigne envoyée : niveau, couleur et texte libre mis à leur place. */
export function iaPrompt(t: IaTool, level: number, color: number, text: string, masked: boolean): string {
  let p = t.prompt;
  if (t.levels) p = p.split("{S}").join(t.levels[Math.min(4, Math.max(0, level - 1))]);
  if (t.colors) p = p.split("{COLOR}").join(t.colors[Math.min(t.colors.length - 1, Math.max(0, color))][1]);
  p = p.split("{TEXT}").join(text.trim().replace(/[{}]/g, ""));
  return p + (masked ? IA_MASK_NOTE : "");
}
