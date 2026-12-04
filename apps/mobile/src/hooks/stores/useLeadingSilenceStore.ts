import { create } from 'zustand'

import type { LyricFileData } from '@/types/player/lyrics'

/** 保持する曲数の上限 */
const MAX_ENTRIES = 30

interface LeadingSilenceState {
	/** 曲の uniqueKey ごとの，開頭の無音の長さ．単位は秒で，媒体時間 */
	silenceByTrack: Record<string, number>
	setSilence: (trackId: string, seconds: number) => void
}

/**
 * 曲の開頭にある無音の長さ．ネイティブの再生処理が，曲を先頭から再生するたびに測って通知する．
 * 動画の冒頭にロゴだけが表示される区間など，音楽が始まるまでのずれを歌詞に反映するために使う．
 * 再生位置は無音スキップの設定にかかわらず媒体時間のままなので，この値と無音スキップは競合しない．
 */
export const useLeadingSilenceStore = create<LeadingSilenceState>()((set) => ({
	silenceByTrack: {},
	setSilence: (trackId, seconds) =>
		set((state) => {
			if (state.silenceByTrack[trackId] === seconds) return state
			const entries = Object.entries({
				...state.silenceByTrack,
				[trackId]: seconds,
			})
			return { silenceByTrack: Object.fromEntries(entries.slice(-MAX_ENTRIES)) }
		}),
}))

export const getLeadingSilence = (trackId: string): number =>
	useLeadingSilenceStore.getState().silenceByTrack[trackId] ?? 0

/** 歌詞に自動で加えるずれ，秒．開頭の無音の補正が必要な歌詞でだけ 0 以外になる */
export const autoLyricOffset = (
	lyrics: Pick<LyricFileData, 'misc'> | undefined,
	silenceSeconds: number,
): number => (lyrics?.misc?.leadingSilenceCompensation ? silenceSeconds : 0)
