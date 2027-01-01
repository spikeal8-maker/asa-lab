import type { ObservationRating } from '../classroom-observation-api';
import type { ParticipantMetrics, ParticipantSettings } from '../classroom-participants-api';

export interface RatingClassroom {
  id: string;
  title: string;
  status: string;
  teacherRole?: string;
}

export interface ClassroomRatingLeader {
  rank: 1 | 2 | 3;
  score: number;
  periodDays: ObservationRating['ratingPeriodDays'];
  tied: boolean;
}

type RatingMetric = Partial<ObservationRating>;
const names = new Intl.Collator('ru-RU', { sensitivity: 'base', numeric: true });

function validRating(metric: RatingMetric | undefined): metric is ObservationRating {
  return (
    metric !== undefined &&
    typeof metric.averageRating === 'number' &&
    Number.isFinite(metric.averageRating) &&
    metric.averageRating >= 0 &&
    metric.averageRating <= 100 &&
    typeof metric.ratingParticipants === 'number' &&
    Number.isSafeInteger(metric.ratingParticipants) &&
    metric.ratingParticipants > 0 &&
    (metric.ratingPeriodDays === 7 ||
      metric.ratingPeriodDays === 30 ||
      metric.ratingPeriodDays === 90)
  );
}

/** Pass the complete authorized role list, before search or visual sorting. */
export function classroomRatingLeaders(
  roleItems: readonly RatingClassroom[],
  metrics: ReadonlyMap<string, RatingMetric>,
): Map<string, ClassroomRatingLeader> {
  const result = new Map<string, ClassroomRatingLeader>();
  if (
    roleItems.some((item) => {
      const metric = metrics.get(item.id);
      return (
        metric === undefined ||
        metric.averageRating === undefined ||
        metric.ratingParticipants === undefined ||
        metric.ratingPeriodDays === undefined
      );
    })
  )
    return result;

  const candidates: Array<{ classroom: RatingClassroom; rating: ObservationRating }> = [];
  for (const classroom of roleItems) {
    if (
      classroom.status !== 'active' ||
      (classroom.teacherRole !== 'owner' && classroom.teacherRole !== 'co_teacher')
    )
      continue;
    const rating = metrics.get(classroom.id);
    if (validRating(rating)) candidates.push({ classroom, rating });
  }
  if (new Set(candidates.map(({ rating }) => rating.ratingPeriodDays)).size > 1) return result;

  candidates.sort(
    (a, b) =>
      b.rating.averageRating! - a.rating.averageRating! ||
      names.compare(a.classroom.title, b.classroom.title) ||
      (a.classroom.id < b.classroom.id ? -1 : a.classroom.id > b.classroom.id ? 1 : 0),
  );
  candidates.slice(0, 3).forEach(({ classroom, rating }, index) => {
    result.set(classroom.id, {
      rank: (index + 1) as 1 | 2 | 3,
      score: rating.averageRating!,
      periodDays: rating.ratingPeriodDays,
      tied: candidates.some(
        (candidate) =>
          candidate.classroom.id !== classroom.id &&
          candidate.rating.averageRating === rating.averageRating,
      ),
    });
  });
  return result;
}

export function classroomRatingLeaderLabel(leader: ClassroomRatingLeader): string {
  return `${leader.rank}-е место по среднему рейтингу среди активных классов текущей роли за последние ${leader.periodDays} дней. Рейтинг: ${leader.score} из 100.${leader.tied ? ' Есть равный рейтинг.' : ''} При равном рейтинге порядок определяется названием класса (числа по возрастанию), затем идентификатором.`;
}

type ParticipantPlace = { rank: 1 | 2 | 3; label: string };

/** PostgreSQL ranks the whole class, including ties (1, 1, 3). The roster
 * index is just a row number and changes with search and sorting. */
export function participantRatingLeaders(
  items: readonly Pick<ParticipantMetrics, 'seatId' | 'rank' | 'score'>[],
  days: ParticipantSettings['periodDays'] | undefined,
): Map<string, ParticipantPlace> {
  const leaders = new Map<string, ParticipantPlace>();
  if (days !== 7 && days !== 30 && days !== 90) return leaders;
  const counts = [0, 0, 0, 0];
  for (const { seatId, rank, score } of items) {
    if (
      (rank !== 1 && rank !== 2 && rank !== 3) ||
      typeof score !== 'number' ||
      !Number.isFinite(score) ||
      score <= 0 ||
      score > 100
    )
      continue;
    counts[rank] = (counts[rank] ?? 0) + 1;
    leaders.set(seatId, { rank, label: `${rank}-е место в классе за ${days} дней.` });
  }
  for (const place of leaders.values()) {
    if ((counts[place.rank] ?? 0) > 1) place.label += ' Место делят несколько учеников.';
  }
  return leaders;
}
