import { errAsync, ResultAsync } from 'neverthrow'
import { fetch } from 'react-native-nitro-fetch'

import type {
	SirenResponse,
	SirenSongDetail,
	SirenSongList,
	SirenSongListItem,
} from '@/types/apis/siren'
import type { LyricProviderResponseData } from '@/types/player/lyrics'
import log from '@/utils/log'

const logger = log.extend('API.Siren')

const BASE_URL = 'https://monster-siren.hypergryph.com/api'
const SONG_LIST_TTL_MS = 6 * 60 * 60 * 1000
const MAX_DETAIL_REQUESTS = 3
const MIN_NAME_LENGTH = 2

const ARKNIGHTS_PATTERN =
	/明日方舟|アークナイツ|arknights|塞壬唱片|塞壬|monster\s*siren|\bmsr\b/i

/** 「&amp;」のような HTML 実体を戻す．「&」以外の実体は記号なので除く */
const decodeEntities = (text: string): string =>
	text.replace(
		/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[0-9a-f]+);/gi,
		(_m, e: string) => (e.toLowerCase() === 'amp' ? '&' : ''),
	)

/** 記号と空白を除いて小文字にそろえる．「&」は「and」と同じ扱いにする */
const normalize = (text: string): string =>
	decodeEntities(text)
		.normalize('NFKC')
		.toLowerCase()
		.replace(/&/g, 'and')
		.replace(/[\s -⁯　-〿!-/:-@[-`{-~]/g, '')

export class SirenApi {
	private songListCache: {
		fetchedAt: number
		songs: SirenSongListItem[]
	} | null = null

	/** 明日方舟に関する曲かどうかを，投稿者名とタイトルから判定する */
	isArknightsRelated(...texts: (string | null | undefined)[]): boolean {
		return texts.some((text) => !!text && ARKNIGHTS_PATTERN.test(text))
	}

	private getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
		return fetch(url, { signal }).then((res) => {
			if (!res.ok) {
				throw new Error(`Siren API error: ${res.status} ${res.statusText}`)
			}
			return res.json() as Promise<T>
		})
	}

	private getSongList(
		signal?: AbortSignal,
	): ResultAsync<SirenSongListItem[], Error> {
		const cached = this.songListCache
		if (cached && Date.now() - cached.fetchedAt < SONG_LIST_TTL_MS) {
			return ResultAsync.fromSafePromise(Promise.resolve(cached.songs))
		}
		return ResultAsync.fromPromise(
			this.getJson<SirenResponse<SirenSongList>>(`${BASE_URL}/songs`, signal),
			(e) => new Error('Failed to fetch the Siren song list', { cause: e }),
		).map((res) => {
			const songs = res.data?.list ?? []
			this.songListCache = { fetchedAt: Date.now(), songs }
			return songs
		})
	}

	private getSongDetail(
		cid: string,
		signal?: AbortSignal,
	): ResultAsync<SirenSongDetail, Error> {
		return ResultAsync.fromPromise(
			this.getJson<SirenResponse<SirenSongDetail>>(
				`${BASE_URL}/song/${encodeURIComponent(cid)}`,
				signal,
			),
			(e) => new Error('Failed to fetch the Siren song detail', { cause: e }),
		).map((res) => res.data)
	}

	private getLrc(
		url: string,
		signal?: AbortSignal,
	): ResultAsync<string, Error> {
		return ResultAsync.fromPromise(
			fetch(url, { signal }).then((res) => {
				if (!res.ok) {
					throw new Error(`Siren lyric error: ${res.status} ${res.statusText}`)
				}
				return res.text()
			}),
			(e) => new Error('Failed to download the Siren lyric', { cause: e }),
		)
	}

	/**
	 * 候補の文字列は優先度の高い順に並べる．
	 * 曲名が含まれる最初の文字列だけを採用し，その中で曲名が長い順に返す．
	 * 優先度の低い文字列の曲名は，高い文字列に一致がある限り使わない．
	 */
	private findCandidates(
		songs: SirenSongListItem[],
		keywords: string[],
	): SirenSongListItem[] {
		for (const keyword of keywords) {
			const target = normalize(keyword)
			if (target.length === 0) continue
			const scored: { song: SirenSongListItem; length: number }[] = []
			for (const song of songs) {
				const name = normalize(song.name)
				if (name.length < MIN_NAME_LENGTH) continue
				if (target.includes(name)) scored.push({ song, length: name.length })
			}
			if (scored.length > 0) {
				return scored.sort((a, b) => b.length - a.length).map((s) => s.song)
			}
		}
		return []
	}

	private parseLyrics(content: string): LyricProviderResponseData {
		const lrc = content
			.replace(/\r\n?/g, '\n')
			.split('\n')
			.map((line) => line.trim())
			.filter((line) => line.length > 0)
			.join('\n')
		// 公式の歌詞は曲だけの音源の時刻で書かれている．MV の冒頭に無音があれば，その分だけずらして表示する
		return {
			lrc,
			tlyric: undefined,
			romalrc: undefined,
			leadingSilenceCompensation: true,
		}
	}

	/**
	 * 塞壬唱片の公式サイトから歌詞を取得する．
	 * 歌詞の登録がある曲は一部のみであり，見つからない場合はエラーを返す．
	 */
	searchBestMatchedLyrics(
		keywords: string[],
		signal?: AbortSignal,
	): ResultAsync<LyricProviderResponseData, Error> {
		return this.getSongList(signal).andThen((songs) => {
			const candidates = this.findCandidates(songs, keywords).slice(
				0,
				MAX_DETAIL_REQUESTS,
			)
			if (candidates.length === 0) {
				return errAsync(new Error('No matching song on Siren'))
			}

			const tryAt = (
				index: number,
			): ResultAsync<LyricProviderResponseData, Error> => {
				if (index >= candidates.length) {
					return errAsync(new Error('No lyric on Siren'))
				}
				return this.getSongDetail(candidates[index].cid, signal).andThen(
					(detail) => {
						if (!detail.lyricUrl) return tryAt(index + 1)
						logger.debug('Siren lyric found', { name: detail.name })
						return this.getLrc(detail.lyricUrl, signal).andThen((content) => {
							const parsed = this.parseLyrics(content)
							return parsed.lrc
								? ResultAsync.fromSafePromise(Promise.resolve(parsed))
								: tryAt(index + 1)
						})
					},
				)
			}
			return tryAt(0)
		})
	}
}

export const sirenApi = new SirenApi()
