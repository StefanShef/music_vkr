/** DTO ответов API. Источник истины по полям — server.mjs. */

export interface Track {
  title: string;
  artist: string;
  album?: string | null;
  date?: string | null;
  durationMs?: number | null;
  coverUrl?: string | null;
  coverSource?: "caa" | "deezer" | null;
  rank?: number | null;
  artistPhoto?: string | null;
  mbid?: string | null;
  deezerId?: number | string | null;
  position?: number | null;
  canonicalId?: string;
  reason?: { title: string; artist: string } | null;
}

export interface AlbumSummary {
  mbid?: string | null;
  deezerId?: number | string | null;
  title: string;
  date?: string | null;
  coverUrl?: string | null;
  coverSource?: "caa" | "deezer" | null;
}

export interface ArtistData {
  name: string;
  photo?: string | null;
  albums: AlbumSummary[];
  tracks: Track[];
}

export interface AlbumDetails {
  title: string;
  coverUrl?: string | null;
  coverSource?: "caa" | "deezer" | null;
  artist?: string | null;
  tracks: Track[];
}

export interface CoverResult {
  coverUrl?: string | null;
  coverSource?: "caa" | "deezer" | null;
}

export interface LyricsResult {
  synced?: string | null;
  plain?: string | null;
  instrumental?: boolean;
  refDuration?: number | null;
}

export interface SuggestItem {
  title: string;
  artist: string;
}

export interface User {
  id: number;
  email: string;
  name: string;
}

export interface LikedRow {
  trackId: string;
  track: Track;
}

export interface PlaylistSummary {
  id: number;
  name: string;
  trackCount: number;
  isPublic?: boolean;
  /** false — совместный плейлист, где я участник (не владелец). */
  isOwner?: boolean;
  ownerName?: string;
  /** Мои права: у владельца всегда true. */
  canAdd?: boolean;
  canRemove?: boolean;
}

export interface PlaylistTrackRow {
  trackId: string;
  track: Track;
}

export type PlaylistRole = "owner" | "member" | "viewer";

export interface PlaylistDetails {
  id: number;
  name: string;
  isPublic: boolean;
  ownerName?: string;
  /** owner — я владелец; member — я участник; viewer — чужой открытый. */
  role?: PlaylistRole;
  canAdd?: boolean;
  canRemove?: boolean;
  tracks: PlaylistTrackRow[];
}

export interface PlaylistMember {
  userId: number;
  name: string;
  friendCode: string;
  canAdd: boolean;
  canRemove: boolean;
}

export interface ProfileStats {
  weekMinutes: number;
  totalMinutes: number;
  likesCount: number;
  friendsCount: number;
  topArtists: { artist: string; minutes: number }[];
}

export interface FriendEntry {
  id: number;
  name: string;
  friendCode: string;
}

export interface FriendRequestEntry {
  id: number;
  name: string;
  friendCode: string;
}

export interface ProfileData {
  user: { name: string; friendCode: string };
  stats: ProfileStats;
  publicPlaylists: PlaylistSummary[];
  friends: FriendEntry[];
  friendRequests?: {
    incoming: FriendRequestEntry[];
    outgoing: FriendRequestEntry[];
  };
}

export interface FriendRequestResult {
  status: "sent" | "accepted";
  friend?: { name: string };
  error?: string;
}

export interface RoomSummary {
  id: number;
  name: string;
  playlistName?: string;
  ownerName?: string;
  trackCount: number;
  isPublic?: boolean;
}

export interface LeaderboardRow {
  name: string;
  guessed: number;
  missed: number;
  durationMs: number;
}

export interface RoomDetails {
  id: number;
  name: string;
  ownerName: string;
  tracks: { title: string; artist: string }[];
  leaderboard: LeaderboardRow[];
}

export interface RoomsList {
  mine: RoomSummary[];
  friends: RoomSummary[];
}
