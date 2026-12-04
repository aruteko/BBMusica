export interface SirenResponse<T> {
	code: number
	msg: string
	data: T
}

export interface SirenSongListItem {
	cid: string
	name: string
	albumCid: string
	artists: string[]
}

export interface SirenSongList {
	list: SirenSongListItem[]
}

export interface SirenSongDetail {
	cid: string
	name: string
	albumCid: string
	sourceUrl: string | null
	lyricUrl: string | null
	mvUrl: string | null
	mvCoverUrl: string | null
	artists: string[]
}
