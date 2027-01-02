// Accès au moteur (Rust). Hors de l'application (navigateur seul), des données
// fictives sont utilisées : pratique pour travailler sur l'interface.
import { mock, mockListen } from "./mock";
import { noterEchec, noterResultat } from "./rapports";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type Color = "red" | "yellow" | "green" | "blue" | "purple";
export const COLORS: Color[] = ["red", "yellow", "green", "blue", "purple"];
export type Kind = "raw" | "image" | "psd" | "video";
export type Category = "perso" | "client" | "mariage" | "evenement";

export interface Entry {
  path: string; name: string; dir: string; ext: string; kind: Kind;
  size: number; mtime: number; rating: number; label: Color | null;
  /** Capture One : retouchée, exportée (rempli après la lecture du dossier). */
  c1?: "edited" | "exported";
  /** Déjà copiée dans le dossier Livraison du projet. */
  delivered?: boolean;
  /** L'état Capture One de son dossier a été lu. */
  c1Lu?: boolean;
  /** Choisie par le client dans sa galerie en ligne. */
  picked?: boolean;
  /** Coup de cœur ou note du client. */
  remark?: Remark;
  /** Mots-clés IPTC (dc:subject) lus dans le XMP. */
  keywords?: string[];
  /** Personnes et décor reconnus (onglet Personnes de Trier). */
  people?: string[]; place?: string | null;
}
export interface OpReport { done: number; bytes: number; moves: [string, string][]; renamed: [string, string][]; failed: [string, string][]; dest: string }
export interface DirStats { files: number; dirs: number; bytes: number; photos: number; videos: number }
export interface DeliveryCheck {
  selection_dir: string | null; delivery_dir: string | null; selected: number; delivered: number;
  ok: string[]; missing: string[]; extra: string[]; duplicates: [string, string[]][];
}
export interface C1Summary { total: number; edited: number; exported: number; selected: number; selEdited: number; selExported: number }
export interface Dir { name: string; path: string }
/** Un passage de la sauvegarde progressive d'un disque (sauvegarde.rs). */
export interface Passage { id: string; date: number; files: number; bytes: number; new: number; changed: number; moved: number; gone: number; copied: number; ms: number; complete: boolean; bad: number }
export interface Sauvegarde { home: string; archive: string; id: string; name: string; source: string | null; open: boolean; running: boolean; runs: Passage[] }
export interface SauvePlan { first: boolean; files: number; bytes: number; todo: number; todoBytes: number; changed: number; moved: number; free: number | null; missing: number; unread: number; links: number; others: string[]; speed: number | null }
export interface SauveItem { name: string; path: string; dir: boolean; files: number; size: number; time: number }
export interface Rendu { copied: number; there: number; beside: string[]; failed: [string, string][]; bytes: number; dest: string }
/** Recherche par nom ; `rank` : 0 = exactement ce nom, 4 = une partie des mots est dans le chemin. */
export interface FindHit { path: string; name: string; isDir: boolean; kind: Kind | null; rank: number }
/** Photo retrouvée par sa description ; `path` vide : son disque est débranché. */
export interface SceneFound { path: string; disk: string; rel: string; date: string; text: string; sure: boolean }
export interface DriveCategory { key: Category; folder: string; prefix: string }
export interface Layout {
  photos: string; videos: string; categories: DriveCategory[]; weekly: boolean;
  placeholders: number; photoSubdirs: string[]; videoSubdirs: string[];
  /** Rangement des séances : « nom » = un dossier par personne (CLIENTS › Awa › PHOTOS › Shooting 1, défaut),
   *  « jour » = Année › Mois › Client - date, par semaine ou par mois (anciens). */
  tree?: "nom" | "jour" | "semaine" | "mois"; version?: number;
  /** Photos / rushes directement dans le dossier du projet (défaut) ; photoSubdirs / videoSubdirs ne
   *  listent alors que les dossiers créés en plus (02_SELECTION…). false : dans le 1er sous-dossier. */
  rawInRoot?: boolean;
  /** Dossiers à part, à la racine du disque, pour les photos retouchées et les vidéos finales
   *  (« PHOTOS RETOUCHEES », « VIDEOS EXPORTEES ») : jamais dans le projet, qui est supprimé à la fin. */
  photoExports?: string; videoExports?: string;
}
/** Un client déjà présent sur un disque (list_clients), le plus récent d'abord. */
export interface ClientInfo { name: string; category: Category; date: string; photoDir: string | null; videoDir: string | null }
export interface ClientReq { drive: string; category: Category; name: string; date: string }
/** « C'est pour un client » : ce qui va bouger (assign_preview) ou a bougé (assign_to_client). */
export interface AssignReport {
  photos: number; videos: number; retouched: number; others: number; bytes: number;
  /** Vrai : copie vers un autre disque, l'original reste en place (rien à annuler). */
  copy: boolean;
  photoDir: string | null; videoDir: string | null; photoExports: string | null; videoExports: string | null;
  moves: [string, string][]; failed: [string, string][];
}
export interface RescueReport { moved: number; dest: string; moves: [string, string][]; failed: [string, string][] }
export interface DriveConfig { id: string; name: string; role: "baladeur" | "archive"; layout: Layout; created: number }
export interface Volume { name: string; path: string; config: DriveConfig | null; isCard: boolean }
/** Une personne ou un décor reconnu. « n12 » : gardé en mémoire ; « c… » : trouvé, pas encore nommé. */
/** Une carte répartie par personne ; un fichier absent de `of` est à vérifier. */
export interface PeopleSplit { persons: PersonCard[]; of: Record<string, string>; asks: People["asks"] }
export interface PersonCard { id: string; name: string | null; /** Nom proposé d'après le dossier. */ hint?: string | null; count: number; face: string | null; cover: string }
export interface PersonSpot { path: string; disk: string; rel: string; count: number; cover: string; names: string[] }
export interface PersonWhere { id: string; name: string | null; folders: PersonSpot[]; photos: number; moved: number }
export interface People {
  persons: PersonCard[]; places: PersonCard[];
  /** Photo → personnes, décor. */
  photos: Record<string, [string[], string | null]>;
  asks: { kind: "p" | "d"; a: string; b: string }[]; unread: number;
}
export interface Project {
  id: string; name: string; client: string; category: Category;
  /** « album » : album envoyé d'un dossier qui n'est pas un projet. */
  media: "photo" | "video" | "album";
  /** Dossier des photos retouchées, s'il n'est pas à sa place habituelle. */
  exports?: string;
  /** Fiche d'un album envoyé : projet dont viennent les photos. */
  albumOf?: string;
  created: number; shootDate: string; deadlineDays: number | null; status: Status;
  deliveredAt: number | null; lastActivity: number; archivedAt: number | null; archivePath: string; notes: string;
  /** Nombre de photos choisies par le client, à livrer. */
  deliverCount: number | null;
  /** Personne qui s'occupe de la retouche. */
  assignee: string;
  /** Galerie de sélection en ligne envoyée au client. */
  gallery?: Gallery | null;
  /** Album de livraison en ligne (photos finies, haute définition). */
  album?: Gallery | null;
}
export interface Gallery { id: string; url: string; published: number; count: number; pin: string; expires: number; files: Record<string, string>; appliedAt: number | null; appliedCount: number;
  /** Noms en ligne choisis par le client à la dernière récupération. */
  picked?: string[];
  /** Coups de cœur et petites notes du client (noms en ligne). */
  notes?: Record<string, Remark>;
  /** Album de livraison : occasion et textes choisis. */
  theme?: string; message?: string; thanks?: string; date?: string; cover?: string; until?: number; design?: Design | null;
  /** Album à solder : le client regarde (photos réduites), sans pouvoir télécharger ; `days` : jours de téléchargement à partir du solde. */
  locked?: boolean; days?: number; /** Reste à payer, en FCFA. */ due?: number; /** Vidéos, en plus des `count` photos. */ videos?: number;
  /** Espace du client où l'album est rangé, et son lien : le même à chaque séance. */
  space?: string; spaceUrl?: string }
export interface Space { slug: string; url: string; name: string; visits: number; at: number }
/** Carte de fidélité du studio (`every` : 0 = pas de carte), et les espaces des clients. */
export interface Loyalty { every: number; gift: string; phone: string; list?: Space[] }
/** Le caractère d'un album (listes CHOICE et TYPE de cloud/album.html) ; ce qui manque est tiré au sort par la page. */
export interface Style { lettres: string; fond: string; teinte: string; forme: string; lever: string; ruban: string; arrivee: string; toucher: string; fin: string; semis: string; coin: number; motifs: { nom: string; d: string }[] }
/** Le dessin d'un album, choisi par Claude (`concept` : son idée) ou tiré au sort. `css`, `motif` et `rows` : les albums dessinés avant, affichés tels quels. */
export interface Design { concept: string; message: string; thanks: string; seed: string; style: Partial<Style>; motif: string[]; rows: { style: string; photos: number[]; say: string }[]; css: string }
/** Ce que le client dit d'une photo dans sa galerie. */
export interface Remark { love: boolean; text: string }
export interface Selection { picked: string[]; notes?: Record<string, Remark>; validated: boolean; updated: number; comment: string; opened: number; validatedAt: number | null; downloaded?: number | null; keep?: number | null;
  /** Album à solder : `claimed`, le client dit avoir payé ; `paid`, Wave le confirme et l'album s'est ouvert seul. */
  locked?: boolean | null; until?: number; claimed?: number | null; paid?: number | null; paidSum?: number;
  /** Album : photos téléchargées en entier (noms en ligne) ; `downloaded` : quand toutes l'ont été. */
  got?: string[] }
export interface OnlineCfg { url: string; token: string }
export interface PublishReport { gallery: Gallery; uploaded: number; failed: [string, string][] }
export interface ApplyReport { copied: number; already: number; missing: string[]; dest: string }
export type Status = "tri" | "retouche" | "a_livrer" | "livre";
export interface ProjectEntry extends Project {
  path: string; drivePath: string; driveName: string; lastFileChange: number; fileCount: number;
  /** Fiche posée sur un dossier de rangement (mois, catégorie…), gardée car elle porte une galerie ou des notes : à corriger. */
  misplaced?: { reason: string; shoots: string[] };
}
/** Fiches mal placées corrigées pendant la recherche des projets. */
export interface RepairSummary { retired: string[]; flagged: string[] }
export interface SourceFile { path: string; name: string; kind: Kind; size: number; mtime: number; taken: string | null }
export interface Report { copied: number; skipped: number; failed: [string, string][]; dest: string; bytes: number }
export interface ImportResult { /** Tous les shootings remplis (une carte, plusieurs personnes). */ dirs?: string[]; rawDir?: string | null; /** Les photos de chaque personne de la carte. */ rawDirs?: string[]; photoDir: string | null; videoDir: string | null; report: Report }
/** Photo reçue en prise de vue connectée. */
export interface TetherShot { path: string; name: string; kind: Entry["kind"]; size: number; mtime: number; count: number; backup: boolean | null; error: string | null }
/** Infos de prise de vue d'une photo (lues dans l'EXIF). */
export interface Shot { camera?: string | null; lens?: string | null; iso?: number | null; focal?: number | null; aperture?: number | null; shutter?: string | null; taken?: string | null;
  shutterSec?: number | null; bias?: number | null; make?: string | null; serial?: string | null; owner?: string | null; program?: string | null; mode?: string | null;
  metering?: string | null; flash?: string | null; wb?: string | null; gps?: boolean; width?: number | null; height?: number | null }
/** Fiche IPTC, écrite dans le XMP. */
export interface Iptc { title: string; description: string; creator: string; rights: string; city: string; country: string; keywords: string[] }
/** Champ absent = inchangé ; "" = retirer. */
export type IptcPatch = Partial<Omit<Iptc, "keywords">> & { keywordsAdd?: string[]; keywordsRemove?: string[] }
export interface CameraInfo { gphoto: string | null; cameras: string[]; error: string | null }
export interface TetherReq { mode: "camera" | "folder"; watch: string | null; dest: string; backup: string | null; pattern: string | null; project: string; keepOnCard: boolean }
/** Réglage de l'appareil branché (ISO, vitesse…), libellé en français. */
export interface CamSetting { key: string; label: string; value: string; choices: string[]; readonly: boolean }
/** État de la connexion avec l'appareil pendant la séance. */
export interface TetherStatus { state: "connecte" | "reconnexion" | "arrete"; camera: string | null; battery: string | null; message: string | null;
  /** Logiciel qui garde l'appareil. */ holder?: string | null; /** Autofocus, et déplacement du point, possibles depuis l'ordinateur. */ af?: boolean; mf?: boolean }
/** Image de la visée en direct. */
export interface TetherPreview { data: string; w: number; h: number; /** Luminosité des parties claires, 0-255. */ light: number }
/** Avancement de la récupération des photos de la carte de l'appareil. */
export interface TetherDownload { done: number; total: number; name: string }
/** `font` : nom d'une police installée (`fonts`) ; `color` : « #rrggbb ». Absents : la police de l'application, en blanc. */
export interface Watermark { text: string; logo: string | null; font?: string | null; color?: string | null; position: string; opacity: number; scale: number }
export interface FontInfo { id: string; family: string; style: string }
export interface ExportReport { exported: number; failed: [string, string][]; dest: string }
export interface ImportSuggestion { category: Category; projectName: string; reason: string }
/** Réglages de la planche contact PDF. */
export interface ContactOpts { title: string; columns: number; page: "A4" | "A3" | "Letter"; landscape: boolean; showNames: boolean; showRating: boolean; footer: string }
export interface Review { photos: { index: number; rating: number; issues: string[]; note: string }[]; summary: string }

/** Travaux demandés au moteur et pas encore finis (envoi en ligne, copie…) : pas de redémarrage pendant ce temps. */
export let pendingCalls = 0;
export async function call<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  pendingCalls++;
  try {
    const r = isTauri ? await (await import("@tauri-apps/api/core")).invoke<T>(cmd, args) : await (mock(cmd, args) as Promise<T>);
    noterResultat(cmd, r);
    return r;
  } catch (e) { noterEchec(cmd, e); throw e; } finally { pendingCalls--; }
}

export interface ImportPlace { dir: string; how: "choisi" | "appris" | "vu" | "studio" }
export interface ImportPlaces { photo: ImportPlace | null; video: ImportPlace | null; habit: boolean }
export interface SourceDouble { path: string; at: string; onSource: boolean }

/** « Réunir par personne » (diskorg/reunir.rs). `why` : pourquoi je ne suis pas sûr ; vide, je le suis. */
export interface ReunirRow { rel: string; date: string; photos: number; cover: string; why: string; /** Client de la fiche, qui sera remplacé. */ client: string }
export interface ReunirPerson { id: string; name: string | null; hint: string | null; face: string | null; root: string; drive: string; category: "client" | "perso"; rows: ReunirRow[] }
export interface ReunirMove { from: string; to: string }
/** `other` : ce dossier contient surtout les photos de quelqu'un d'autre ; `unseen` : je n'y ai pas vu ce visage ;
 *  `films` : vidéos qui resteraient dans l'ancien dossier. */
export interface ReunirPlan { folder: string; exists: boolean; moves: ReunirMove[]; stay: string[]; other: boolean; unseen: boolean; films: string[] }
/** Un déplacement coupé : ce qui avait déjà bougé. `last` : on peut l'annuler tout de suite. */
export interface ReunirCut { root: string; drive: string; moves: [string, string][]; last: boolean }
export interface ReunirHome { root: string; drive: string; role: string; category: "client" | "perso"; name: string; folder: string; shoots: number }

export const api = {
  listFolder: (path: string, recursive: boolean) => call<Entry[]>("list_folder", { path, recursive }),
  listDirs: (path: string) => call<Dir[]>("list_dirs", { path }),
  folderStamp: (path: string, deep: boolean) => call<string>("folder_stamp", { path, deep }),
  listAll: (path: string) => call<unknown[]>("list_all", { path }),
  openDefault: (path: string) => call<void>("open_default", { path }),
  c1Open: (path: string) => call<void>("c1_open", { path }),
  homeDirs: () => call<Dir[]>("home_dirs"),
  makeDir: (path: string) => call<void>("make_dir", { path }),
  setMeta: (paths: string[], rating: number | null, label: string | null) =>
    call<void>("set_meta", { paths, rating, label }),
  exifInfo: (path: string) => call<[string, string][]>("exif_info", { path }),
  shotInfos: (paths: string[]) => call<Record<string, Shot>>("shot_infos", { paths }),
  readIptc: (path: string) => call<Iptc>("read_iptc", { path }),
  /** Renvoie [chemin, erreur] pour ce qui a échoué. */
  writeIptc: (paths: string[], patch: IptcPatch) => call<[string, string][]>("write_iptc", { paths, patch }),
  copyFiles: (files: string[], dest: string, pattern: string | null, project: string | null, job?: string) =>
    call<Report>("copy_files", { files, dest, pattern, start: 1, project, job }),
  /** Corbeille du système, ou suppression définitive (`forever`) ; fichiers et dossiers. */
  trashFiles: (files: string[], job?: string, forever = false) => call<number>("trash_files", { files, job, forever }),
  /** Suppression définitive : renvoie [chemin, erreur] pour ce qui a échoué. */
  teamPublish: (dir: string, member: string, data: unknown) => call<void>("team_publish", { dir, member, data }),
  teamRead: (dir: string) => call<unknown[]>("team_read", { dir }),
  movePaths: (items: string[], dest: string, job?: string) => call<OpReport>("move_paths", { items, dest, job }),
  copyPaths: (items: string[], dest: string, job?: string) => call<OpReport>("copy_paths", { items, dest, job }),
  undoMoves: (moves: [string, string][]) => call<number>("undo_moves", { moves }),
  renamePath: (path: string, name: string) => call<string>("rename_path", { path, name }),
  newFolder: (parent: string, name: string) => call<string>("new_folder", { parent, name }),
  dirStats: (path: string) => call<DirStats>("dir_stats", { path }),
  deleteDir: (path: string, permanent: boolean) => call<void>("delete_dir", { path, permanent }),
  /** Dossier à part des photos retouchées (ou vidéos finales) du projet, créé s'il manque : hors du
   *  projet, à la racine du disque (PHOTOS RETOUCHEES/2026/Décembre/Awa - 12 décembre). */
  deliveryFolder: (project: string) => call<string>("delivery_folder", { project }),
  /** Crée (ou retrouve) les dossiers d'un client : photos, vidéos ou les deux. */
  createClient: (req: ClientReq & { photo: boolean; video: boolean }) =>
    call<{ photoDir: string | null; videoDir: string | null }>("create_client", { req }),
  listClients: (drive: string) => call<ClientInfo[]>("list_clients", { drive }),
  /** Ce que ferait assignToClient, sans rien toucher. */
  assignPreview: (req: ClientReq & { paths: string[] }) => call<AssignReport>("assign_preview", { req }),
  assignToClient: (req: ClientReq & { paths: string[] }, job: string) => call<AssignReport>("assign_to_client", { req, job }),
  /** Copie les photos dans 02_SELECTION de leur projet. */
  addToSelection: (files: string[]) => call<{ copied: number; already: number; dest: string; failed: string[] }>("add_to_selection", { files }),
  /** Retouches ou exports restés dans un dossier (à vérifier avant de le supprimer). */
  exportsInside: (dir: string) => call<{ files: number; dirs: string[] }>("exports_inside", { dir }),
  /** Met ces retouches à l'abri dans le dossier à part. */
  rescueExports: (dir: string) => call<RescueReport>("rescue_exports", { dir }),
  checkDelivery: (project: string, selection: string | null = null, delivery: string | null = null) =>
    call<DeliveryCheck>("check_delivery", { project, selection, delivery }),
  agentSend: (key: string, message: string, context: string) => call<void>("agent_send", { key, message, context }),
  agentConfirm: (id: number, ok: boolean) => call<void>("agent_confirm", { id, ok }),
  startDictation: () => call<boolean>("start_dictation"),
  agentStop: () => call<void>("agent_stop"),
  agentReset: () => call<void>("agent_reset"),
  agentMemory: () => call<AgentMemory>("agent_memory"),
  agentTaskStatus: (id: number, status: "resumed" | "ignored") => call<void>("agent_task_status", { id, status }),
  deliveredIn: (dir: string) => call<string[]>("delivered_in", { dir }),
  c1Status: (dir: string) => call<Record<string, "edited" | "exported">>("c1_status", { dir }),
  c1Summary: (path: string) => call<C1Summary>("c1_summary", { path }),
  saveVideoThumb: (path: string, data: number[]) => call<void>("save_video_thumb", { path, data }),
  cacheInfo: () => call<number>("cache_info"),
  clearCache: () => call<void>("clear_cache"),
  volumes: () => call<Volume[]>("volumes"),
  sauvegardes: () => call<Sauvegarde[]>("sauvegarde_list"),
  sauvegardePlan: (source: string, archive: string, job: string) => call<SauvePlan>("sauvegarde_plan", { source, archive, job }),
  sauvegarder: (source: string, archive: string, when: string, job: string) => call<{ head: Passage; paused: boolean; failed: [string, string][]; links: number }>("sauvegarde_run", { source, archive, when, job }),
  sauvegardeStop: (job: string) => call<void>("sauvegarde_stop", { job }),
  sauvegardeVoir: (home: string, run: string, path: string) => call<SauveItem[]>("sauvegarde_browse", { home, run, path }),
  sauvegardePasCopies: (home: string, run: string) => call<[string, string][]>("sauvegarde_failed", { home, run }),
  sauvegardeRendre: (home: string, run: string, path: string, dest: string | null, job: string) => call<Rendu>("sauvegarde_restore", { home, run, path, dest, job }),
  unusedDirs: (path: string) => call<string[]>("unused_dirs", { path }),
  removeUnusedDirs: (path: string, dirs: string[]) => call<number>("remove_unused_dirs", { path, dirs }),
  registerDrive: (path: string, name: string, role: string) => call<DriveConfig>("register_drive", { path, name, role }),
  saveDriveConfig: (path: string, config: DriveConfig) => call<void>("save_drive_config", { path, config }),
  ensureTree: (path: string, d = new Date()) =>
    call<number>("ensure_tree", { path, year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate() }),
  listProjects: () => call<ProjectEntry[]>("list_projects"),
  updateProject: (path: string, patch: Partial<Project>) => call<void>("update_project", { path, patch }),
  trackProject: (path: string, category: Category, media: string) => call<Project>("track_project", { path, category, media }),
  /** « Ne plus suivre » : retire la fiche .planche.json (les fichiers restent). */
  untrackProject: (path: string) => call<void>("untrack_project", { path }),
  projectOf: (path: string) => call<[string, Project] | null>("project_of", { path }),
  /** « Corriger » : rattache galerie/notes à la séance choisie, ou met seulement la fiche de côté. */
  fixMisplacedProject: (path: string, target: string | null) => call<void>("fix_misplaced_project", { path, target }),
  /** Ce qui a été corrigé depuis la dernière lecture (null dans la démo). */
  projectRepairs: () => call<RepairSummary | null>("project_repairs"),
  scanSource: (path: string) => call<SourceFile[]>("scan_source", { path }),
  sourceUnsupported: (path: string) => call<[string, number][]>("source_unsupported", { path }),
  /** Où ira la copie (rien n'est créé) : chez Studio 8, ou comme le photographe range ce disque. */
  importPlaces: (req: Record<string, unknown>) => call<ImportPlaces>("import_places", { req }),
  /** Photos de la carte déjà sur ces disques ; null : une recherche plus récente a pris la suite. */
  sourceDoubles: (source: string, files: [string, number][], roots: string[]) => call<SourceDouble[] | null>("source_doubles", { source, files, roots }),
  importShoot: (req: Record<string, unknown>, job?: string) => call<ImportResult>("import_shoot", { req, job }),
  prepareProject: (req: Record<string, unknown>) => call<[string, string]>("prepare_project", { req }),
  tetherInfo: () => call<CameraInfo>("tether_info"),
  tetherStart: (req: TetherReq) => call<void>("tether_start", { req }),
  tetherStop: () => call<void>("tether_stop"),
  tetherRunning: () => call<boolean>("tether_running"),
  /** Déclenche l'appareil ; la photo arrive par l'événement « tether-shot ». */
  tetherTrigger: () => call<void>("tether_trigger"),
  tetherLive: (on: boolean) => call<void>("tether_live", { on }),
  tetherSettings: () => call<CamSetting[]>("tether_settings"),
  tetherSet: (key: string, value: string) => call<void>("tether_set", { key, value }),
  /** Mise au point : 0 = autofocus, sinon un pas (négatif : plus près). */
  tetherFocus: (step: number) => call<void>("tether_focus", { step }),
  /** Ferme le logiciel qui garde l'appareil ; il est rouvert dès que l'appareil est à nous. */
  tetherTake: () => call<void>("tether_take"),
  diskRoom: (path: string) => call<number | null>("disk_room", { path }),
  /** Visages (x, y, largeur, hauteur, en parts de l'image). */
  faceZones: (path: string) => call<number[][]>("face_zones", { path }),
  /** Récupère les photos de la carte de l'appareil branché ; renvoie le nombre de fichiers copiés. */
  /** `pattern` : noms donnés aux photos récupérées (« Awa_{nnnn} »). */
  tetherDownload: (dest: string, onlyNew: boolean, pattern: string | null) => call<number>("tether_download", { dest, onlyNew, pattern }),
  /** Personnes et décors, reconnus sur l'ordinateur (progression : « people-progress »). */
  peopleAnalyze: (paths: string[]) => call<People>("people_analyze", { paths }),
  peopleMeet: (paths: string[]) => call<People>("people_meet", { paths }),
  /** Qui est sur la carte, fichier par fichier : [chemin, heure en secondes]. Suivi : « split-progress ». */
  peopleSplit: (files: [string, number][]) => call<PeopleSplit>("people_split", { files }),
  peopleSplitStop: () => call<void>("people_split_stop"),
  peopleKnown: () => call<string[]>("people_known"),
  peopleStop: () => call<void>("people_stop"),
  /** Nomme ou réunit des groupes ; rend l'identifiant gardé. */
  peopleName: (kind: "p" | "d", ids: string[], name: string | null) => call<string>("people_name", { kind, ids, name }),
  peopleDiffer: (a: string, b: string) => call<void>("people_differ", { a, b }),
  peopleCorrect: (kind: "p" | "d", paths: string[], id: string, yes: boolean) => call<string>("people_correct", { kind, paths, id, yes }),
  peopleForget: (id: string | null) => call<void>("people_forget", { id }),
  /** Tous les visages connus, tous disques réunis : nommés d'abord, puis à nommer. */
  peopleAll: () => call<{ persons: PersonCard[]; photos: number }>("people_all"),
  /** Dossiers où cette personne apparaît (chemin vide : disque débranché). */
  peopleWhere: (id: string) => call<PersonWhere>("people_where", { id }),
  peoplePhotos: (id: string) => call<Entry[]>("people_photos", { id }),
  /** Regarde des disques entiers ; suivi par « copy-progress ». */
  peopleScan: (roots: string[], job: string) => call<{ photos: number; new: number; unread: number; stopped: boolean; error: string | null }>("people_scan", { roots, job }),
  peopleScanStop: () => call<void>("people_scan_stop"),
  reunirFind: () => call<{ persons: ReunirPerson[]; photos: number; loose: number }>("reunir_find"),
  reunirPlan: (root: string, id: string, name: string, category: string, dirs: string[], films: string[]) => call<ReunirPlan>("reunir_plan", { root, id, name, category, dirs, films }),
  reunirApply: (root: string, sets: { name: string; category: string; moves: ReunirMove[] }[], job: string) => call<{ done: number; failed: [string, string][]; moves: [string, string][]; archived: number }>("reunir_apply", { root, sets, job }),
  /** Déplacements coupés (courant, fermeture) : terminés proprement, et dits une seule fois. */
  reunirCuts: () => call<ReunirCut[]>("reunir_cuts"),
  /** Les dossiers que cette personne a déjà sur les disques branchés. */
  reunirHomes: (id: string) => call<ReunirHome[]>("reunir_homes", { id }),
  albumPublish: (cfg: OnlineCfg, req: Record<string, unknown>, job: string) => call<Gallery>("album_publish", { cfg, req, job }),
  albumNew: (dir: string, project: string) => call<[string, Project]>("album_new", { dir, project }),
  albumsFree: () => call<[string, Project][]>("albums_free"),
  albumState: (cfg: OnlineCfg, project: string) => call<Selection>("album_state", { cfg, project }),
  finishedPlace: (dir: string) => call<boolean>("finished_place", { dir }),
  albumKeep: (cfg: OnlineCfg, project: string, date: number, until: boolean) => call<Gallery>("album_keep", { cfg, project, date, until }),
  /** Le client a soldé : le même lien s'ouvre au téléchargement. */
  albumUnlock: (cfg: OnlineCfg, project: string) => call<Gallery>("album_unlock", { cfg, project }),
  albumRemove: (cfg: OnlineCfg, project: string) => call<void>("album_remove", { cfg, project }),
  spaces: (cfg: OnlineCfg) => call<Loyalty>("spaces", { cfg }),
  loyaltySave: (cfg: OnlineCfg, card: Loyalty) => call<void>("loyalty_save", { cfg, card }),
  /** Range des albums déjà en ligne dans l'espace du client ; `slug` vide : un nouvel espace à ce nom. */
  spaceAdd: (cfg: OnlineCfg, albums: string[], slug: string, name: string) => call<Space>("space_add", { cfg, albums, slug, name }),
  spaceDrop: (cfg: OnlineCfg, project: string) => call<Gallery>("space_drop", { cfg, project }),
  onlineUsage: (cfg: OnlineCfg) => call<{ used: number; free: number; wave?: boolean; album?: number }>("online_usage", { cfg }),
  albumDesign: (key: string, ask: Record<string, unknown>) => call<{ design: Design; usd: number }>("album_design", { key, ask }),
  aiPlaces: (key: string, covers: string[]) => call<{ places: { index: number; name: string }[] }>("ai_places", { key, covers }),
  /** Les réponses arrivent par « find-hits » ; une recherche plus récente arrête la précédente. */
  findNames: (job: number, query: string, roots: string[]) => call<{ stopped: boolean; more: boolean }>("find_names", { job, query, roots }),
  findStop: () => call<void>("find_stop"),
  sceneState: () => call<{ name: string; count: number }[]>("scene_state"),
  sceneEstimate: (roots: string[]) => call<{ photos: number; known: number; todo: number; usd: number }>("scene_estimate", { roots }),
  scenePrepare: (key: string, roots: string[], job: string) => call<{ described: number; reused: number; refused: number; stopped: boolean; error: string | null }>("scene_prepare", { key, roots, job }),
  sceneStop: () => call<void>("scene_stop"),
  sceneWords: (query: string) => call<{ photos: SceneFound[]; moved: number }>("scene_words", { query }),
  sceneSearch: (key: string, query: string, today: string) => call<{ photos: SceneFound[]; moved: number }>("scene_search", { key, query, today }),
  openDiskAccessSettings: () => call<void>("open_disk_access_settings"),
  warmCache: (paths: string[], previews = true, keep = false) => call<void>("warm_cache", { paths, previews, keep }).catch(() => {}),
  archiveProject: (path: string, archive: string, job?: string) => call<Report>("archive_project", { path, archive, job }),
  exportJpeg: (req: Record<string, unknown>, job?: string) => call<ExportReport>("export_jpeg", { req, job }),
  /** Polices de cet ordinateur qui savent écrire un nom. */
  fonts: () => call<FontInfo[]>("fonts"),
  /** « Par mois » et « Par nom » de la Bibliothèque (mois.rs) : lus dans la liste gardée sur l'ordinateur. */
  monthsView: () => call<MonthsView>("months_view"),
  monthsPhotos: (month: string) => call<MonthPhotos>("months_photos", { month }),
  /** Relit les disques branchés ; seuls les fichiers nouveaux sont ouverts. */
  monthsScan: () => call<MonthsDone>("months_scan", { tz: -new Date().getTimezoneOffset() }),
  monthsStop: () => call<void>("months_stop"),
  monthsUpdate: (dirs: string[], deep: boolean) => call<MonthsDone>("months_update", { dirs, deep, tz: -new Date().getTimezoneOffset() }),
  /** À qui est chaque dossier : [clé, nom] (nom vide : personne). Même clé = même personne. */
  monthsOwners: (dirs: string[]) => call<[string, string][]>("months_owners", { dirs }),
  monthsForget: (id: string) => call<void>("months_forget", { id }),
  /** Dossier du mois parmi les photos retouchées du disque où est ce fichier (rien n'est créé). */
  exportsMonth: (dir: string, year: number, month: number) => call<string>("exports_month", { dir, year, month }),
  onlinePing: (cfg: OnlineCfg) => call<void>("online_ping", { cfg }),
  /** JPEG tel que le client le verra. `files` : la photo, ou le RAW et son JPEG. */
  galleryPreview: (files: string[], maxEdge: number, quality: number, watermark: Watermark | null) => call<ArrayBuffer>("gallery_preview", { files, maxEdge, quality, watermark }),
  galleryPublish: (cfg: OnlineCfg, req: Record<string, unknown>, job?: string) => call<PublishReport>("gallery_publish", { cfg, req, job }),
  gallerySelection: (cfg: OnlineCfg, project: string) => call<Selection>("gallery_selection", { cfg, project }),
  galleryApply: (project: string, picked: string[]) => call<ApplyReport>("gallery_apply", { project, picked }),
  galleryNotes: (project: string, notes: Record<string, Remark>) => call<null>("gallery_notes", { project, notes }),
  galleryMark: (project: string, picked: string[]) => call<null>("gallery_mark", { project, picked }),
  galleryReopen: (cfg: OnlineCfg, project: string) => call<void>("gallery_reopen", { cfg, project }),
  galleryRemove: (cfg: OnlineCfg, project: string) => call<void>("gallery_remove", { cfg, project }),
  aiSuggestImport: (key: string, files: string[], hint: string) => call<ImportSuggestion>("ai_suggest_import", { key, files, hint }),
  aiReview: (key: string, paths: string[], brief: string) => call<Review>("ai_review", { key, paths, brief }),
  /** Préférences Claude gardées côté Rust : modèle de rangement (« fable » par défaut, ou « opus »). */
  setAiPrefs: (prefs: { organizeModel: "fable" | "opus" }) => call<"fable" | "opus" | null>("set_ai_prefs", { prefs }),
  /** Pivote sans perte : 1 = 90° à droite, -1 = 90° à gauche. Renvoie [chemin, erreur] pour ce qui a échoué. */
  rotateFiles: (paths: string[], turns: number) => call<[string, string][]>("rotate_files", { paths, turns }),
  /** Planche contact PDF : renvoie le chemin du PDF créé. */
  contactSheet: (paths: string[], dest: string, opts: ContactOpts, job?: string) => call<string>("contact_sheet", { paths, dest, opts, job }),
  /** Rapports d'erreur (src/rapports.ts) ; `texte` : exactement ce qui part. */
  rapportsLire: () => call<{ kind: string; last: number; n: number; envoye: boolean; texte: string }[]>("rapports_lire"),
  rapportsEnvoyer: (cfg: OnlineCfg) => call<number>("rapports_envoyer", { cfg }),
  rapportsEffacer: () => call<void>("rapports_effacer"),
  /** Avant une mise à jour, qui arrête l'application d'un coup : ce n'est pas un plantage. */
  rapportArretVoulu: (oui: boolean) => call<void>("rapport_arret_voulu", { oui }),
  loadSettings: () => call<unknown>("load_settings"),
  saveSettings: (value: unknown) => call<void>("save_settings", { value }),
};

let convert: ((p: string, s: string) => string) | null = null;
if (isTauri) import("@tauri-apps/api/core").then((m) => (convert = m.convertFileSrc));

/** Version d'affichage par fichier, augmentée après une rotation : la WebView garde les images
 *  un an en cache, et une rotation écrite dans le XMP ne change pas la date du fichier. */
const rotVersion = new Map<string, number>();
export function bumpVersion(path: string) { rotVersion.set(path, (rotVersion.get(path) ?? 0) + 1); }

export interface Off { id: string; disk: string; count: number }
/** `id` : « 2026-12 » ou « sans-date » ; `off` : ce qui est sur des disques débranchés ; `names` : nom, fichiers, dont débranchés, et une photo. */
export interface MonthSum { id: string; photos: number; videos: number; byFile: number; names: [string, number, number, string | null][]; covers: string[]; off: Off[] }
export interface PersonSum { cat: string; name: string; photos: number; videos: number; cover: string | null; places: { path: string; disk: string }[] }
export interface MonthsView { months: MonthSum[]; people: PersonSum[]; unread: string[] }
export interface MonthPhotos { items: (Entry & { who: string; byFile: boolean; copies: string[]; onArchive: boolean })[]; off: Off[] }
export interface MonthsDone { found: number; read: number; gone: number; stopped: boolean }

/** URL d'un fichier servie par un protocole interne (thumb, preview, full, media). */
export function fileUrl(scheme: "thumb" | "preview" | "full" | "media", path: string, v?: number | string): string {
  const r = rotVersion.get(path);
  if (r && scheme !== "media") v = (v ?? "") + "-r" + r;
  if (!isTauri) return mockUrl(path, r);
  const base = convert
    ? convert(path, scheme)
    : navigator.userAgent.includes("Windows")
      ? `http://${scheme}.localhost/${encodeURIComponent(path)}`
      : `${scheme}://localhost/${encodeURIComponent(path)}`;
  return v !== undefined ? `${base}?v=${v}` : base;
}

function mockUrl(path: string, turns = 0): string {
  let h = 0;
  for (const c of path) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = h % 360, b = (a + 40 + (h % 80)) % 360;
  // En démo, chaque rotation inverse l'orientation de l'image fictive.
  const portrait = (h % 4 === 0) !== (turns % 2 === 1);
  const [w, hh] = portrait ? [400, 600] : [600, 400];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${hh}"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${a},45%,55%)"/><stop offset="1" stop-color="hsl(${b},50%,22%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/><circle cx="${w * 0.6}" cy="${hh * 0.42}" r="${Math.min(w, hh) * 0.16}" fill="rgba(255,240,220,.55)"/><rect x="0" y="${hh * 0.72}" width="100%" height="${hh * 0.28}" fill="rgba(0,0,0,.25)"/></svg>`;
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg);
}

export async function listen<T>(event: string, cb: (payload: T) => void): Promise<() => void> {
  if (!isTauri) return mockListen(event, cb as (p: unknown) => void);
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (e) => cb(e.payload));
}

export async function pickFolder(title: string, defaultPath?: string): Promise<string | null> {
  if (!isTauri) return "/Volumes/Baladeur 1/PHOTOS";
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ directory: true, multiple: false, title, defaultPath });
  return typeof r === "string" ? r : null;
}

export async function pickPhotos(title: string, defaultPath?: string, films = false): Promise<string[]> {
  if (!isTauri) return films ? ["/Volumes/Baladeur 1/PHOTOS/DSC_1207.MOV"] : ["/Volumes/Baladeur 1/PHOTOS/DSC_1200.JPG", "/Volumes/Baladeur 1/PHOTOS/DSC_1206.JPG"];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: true, title, defaultPath, filters: [films ? { name: "Vidéos", extensions: ["mp4", "mov", "m4v"] } : { name: "Photos", extensions: ["jpg", "jpeg", "png", "tif", "tiff", "heic", "webp"] }] });
  return Array.isArray(r) ? r : r ? [r] : [];
}
export async function pickFile(title: string, exts: string[]): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, title, filters: [{ name: "Image", extensions: exts }] });
  return typeof r === "string" ? r : null;
}

export async function reveal(path: string) {
  if (!isTauri) return;
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

export async function openUrl(url: string) {
  if (!isTauri) { window.open(url, "_blank"); return; }
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export async function notify(title: string, body: string) {
  if (!isTauri) return console.info("[notification]", title, body);
  const n = await import("@tauri-apps/plugin-notification");
  let ok = await n.isPermissionGranted();
  if (!ok) ok = (await n.requestPermission()) === "granted";
  if (ok) n.sendNotification({ title, body });
}

export async function setAutostart(on: boolean) {
  if (!isTauri) return;
  const a = await import("@tauri-apps/plugin-autostart");
  if (on) await a.enable(); else await a.disable();
}

export async function focusWindow() {
  if (!isTauri) return;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const w = getCurrentWindow();
  await w.unminimize(); await w.show(); await w.setFocus();
}

export const sep = () => (isTauri && navigator.userAgent.includes("Windows") ? "\\" : "/");
export function join(...parts: string[]): string {
  const s = (parts[0]?.includes("\\") && !parts[0]?.includes("/")) || /^[A-Za-z]:$/.test(parts[0] ?? "") ? "\\" : "/";
  return parts.filter(Boolean).map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, "") : p.replace(/^[\\/]+|[\\/]+$/g, ""))).join(s);
}
export function basename(p: string): string { return p.split(/[\\/]/).filter(Boolean).pop() ?? p; }
export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  if (i <= 0) return p.slice(0, i + 1) || p;
  // « E:\Photos » -> « E:\ » (et non « E: », qui désigne le dossier courant du lecteur).
  if (/^[A-Za-z]:$/.test(p.slice(0, i))) return p.slice(0, i + 1);
  return p.slice(0, i);
}

/** Mémoire de l'assistant relue au démarrage (conversation d'avant la fermeture). */
export interface AgentItem { kind: "me" | "text" | "tool" | "error" | "sep" | "note"; text: string; ok?: boolean; detail?: string }
export interface AgentTask { id: number; tool: string; summary: string; started: number; status: string; result: string }
export interface AgentMemory { items: AgentItem[]; interrupted: AgentTask[] }

/** Plein écran de la fenêtre entière (Mac et Windows), ou de la page dans la démo. */
export async function setFullscreen(on: boolean): Promise<void> {
  if (isTauri) return (await import("@tauri-apps/api/window")).getCurrentWindow().setFullscreen(on);
  if (on) await document.documentElement.requestFullscreen?.(); else if (document.fullscreenElement) await document.exitFullscreen();
}
export async function isFullscreen(): Promise<boolean> {
  return isTauri ? (await import("@tauri-apps/api/window")).getCurrentWindow().isFullscreen() : !!document.fullscreenElement;
}
