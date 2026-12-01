import { z } from "zod";
import { ApiError, ownerLock, type Executor } from "./core.js";
import type { App } from "./http.js";
import { requireSession } from "./sessions.js";

const avatar = z.number().int().min(0).max(8);
const player = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  avatar,
  rank: z.number().int().positive(),
  score: z.object({ normal: z.number(), support: z.number(), levels: z.number(), towns: z.number(), total: z.number() }),
});
const pageSize = 50;

const languagePrefix = (header: string | undefined) => {
  const supported = (header ?? "").split(",").map((part) => {
    const [tag, quality] = part.trim().toLowerCase().split(";");
    return { language: tag?.split("-")[0], weight: quality ? Number(quality.trim().replace(/^q=/, "")) : 1 };
  }).filter(({ language, weight }) => (language === "tr" || language === "en") && weight > 0);
  supported.sort((a, b) => b.weight - a.weight);
  return supported[0]?.language === "tr" ? "Oyuncu" : "Player";
};

export const ensureRankingProfile = async (tx: Executor, owner: string, language?: string) => {
  const [existing] = await tx`select number from ranking_profiles where user_id=${owner}`;
  if (existing) return;
  await ownerLock(tx, owner);
  const [inserted] = await tx`insert into ranking_profiles (user_id) values (${owner})
      on conflict (user_id) do nothing returning number`;
  if (!inserted) return;
  const name = languagePrefix(language) + Number(inserted.number);
  await tx`update ranking_profiles set username=${name}, username_key=${name.toLowerCase()} where user_id=${owner}`;
};

const anchors = [[1, 0], [8, 10500], [15, 41000], [24, 95000], [33, 175000], [42, 290000]] as const;
const currentFloors = Array.from({ length: 42 }, (_, index) => {
  const stage = index + 1;
  const upper = anchors.findIndex(([level]) => level >= stage);
  if (upper < 1) return 0;
  const [a, x] = anchors[upper - 1]!;
  const [b, y] = anchors[upper]!;
  return Math.round(x + (y - x) * ((stage - a) / (b - a)) ** 1.25);
});
const modernFloors = [0,20,60,120,320,720,1400,2300,3000,3800];
const legacyFloors = [0,20,60,120,200,320,480,680,920,1200];

const ranking = (db: Executor) => db`
  with inputs as (
    select p.number, p.user_id, p.username, p.avatar, s.payload,
      coalesce((s.payload->>'xp')::numeric, 0) as xp
    from ranking_profiles p join users u on u.id=p.user_id
    left join game_saves s on s.user_id=u.id
    where not u.deleted and u.status='active' and p.username is not null
  ), points as (
    select number,user_id,username,avatar,
      coalesce((payload #>> '{rankingOrders,normal}')::numeric,0)/4 as normal,
      coalesce((payload #>> '{rankingOrders,support}')::numeric,0)/4 as support,
      (case
        when payload->>'orderModelVersion'='1' then
          greatest(1, (select count(*) from unnest(${currentFloors}::integer[]) floor
            where floor <= xp + coalesce((payload->>'generalOrderOffset')::numeric,0)))
          + greatest(0, floor((xp+coalesce((payload->>'generalOrderOffset')::numeric,0)-290000)/16000))
        when payload->>'progressionVersion'='2' then
          (select count(*) from unnest(${modernFloors}::integer[]) floor where floor<=xp) + greatest(0,floor((xp-3800)/850))
        else (select count(*) from unnest(${legacyFloors}::integer[]) floor where floor<=xp) + greatest(0,floor((xp-1200)/400))
      end - 1)*100 as levels,
      greatest(0, (select count(*) from jsonb_object_keys(coalesce(payload->'cities','{}'::jsonb)) city
        where city in ('city1','city2','city3','city4','city5','city6'))-1)*320 as towns
    from inputs
  ), ranked as (
    select *, normal+support+levels+towns as total,
      row_number() over (order by normal+support+levels+towns desc, number asc) as rank,
      count(*) over () as count
    from points
  )
`;

const asPlayer = (row: Record<string, unknown>) => player.parse({
  id: Number(row.number), name: row.username, avatar: Number(row.avatar), rank: Number(row.rank),
  score: { normal: Number(row.normal), support: Number(row.support), levels: Number(row.levels), towns: Number(row.towns), total: Number(row.total) },
});

export const registerRanking = (app: App) => {
  app.get("/v1/ranking", {
    schema: {
      querystring: z.object({ page: z.coerce.number().int().min(0).max(100000).default(0), near: z.enum(["me"]).optional() }),
      response: { 200: z.object({ page: z.number(), count: z.number(), me: player, players: z.array(player) }) },
    },
  }, async (request) => {
    const { userID } = await requireSession(app, request);
    await app.db.begin((tx) => ensureRankingProfile(tx, userID, request.headers["accept-language"]));
    const rows = await app.db`${ranking(app.db)}, own as (
      select * from ranked where user_id=${userID}
    ), selected as (
      select least(greatest(0, (count-1)/${pageSize}),
        ${request.query.near === "me"}::boolean
          ::integer * ((rank-1)/${pageSize}) + ${request.query.near ? 0 : request.query.page}) as page
      from own
    )
    select ranked.*, selected.page, ranked.user_id=${userID} as mine
    from ranked cross join selected
    where ranked.user_id=${userID} or ranked.rank between selected.page*${pageSize}+1 and (selected.page+1)*${pageSize}
    order by ranked.rank`;
    const own = rows.find((row) => row.mine);
    if (!own) throw new ApiError("not_found");
    const page = Number(own.page);
    return { page, count: Number(own.count), me: asPlayer(own),
      players: rows.filter((row) => Math.floor((Number(row.rank) - 1)/pageSize) === page).map(asPlayer) };
  });

  app.put("/v1/ranking/profile", {
    schema: { body: z.object({ name: z.string().min(1).max(80), avatar }).strict(),
      response: { 200: z.object({ name: z.string(), avatar }) } },
  }, async (request) => {
    const { userID } = await requireSession(app, request);
    const name = request.body.name.trim().normalize("NFKC");
    const key = name.replace(/İ/g, "i").replace(/ı/g, "i").toLowerCase().normalize("NFKC");
    if (!/^[\p{L}\p{N}_-]{3,20}$/u.test(name)) throw new ApiError("validation");
    try {
      return await app.db.begin(async (tx) => {
        await ensureRankingProfile(tx, userID, request.headers["accept-language"]);
        await ownerLock(tx, userID);
        const [existing] = await tx`select number,username_key from ranking_profiles where user_id=${userID}`;
        const reserved = /^(oyuncu|player)\d+$/.test(key);
        if (reserved && key !== existing?.username_key) throw new ApiError("conflict");
        const [updated] = await tx`update ranking_profiles p set username=${name},username_key=${key},avatar=${request.body.avatar}
          from users u where p.user_id=${userID} and u.id=p.user_id and u.status='active' and not u.deleted returning p.avatar`;
        if (!updated) throw new ApiError("unauthenticated");
        return { name, avatar: Number(updated.avatar) };
      });
    } catch (error) {
      if (typeof error === "object" && error && "code" in error && error.code === "23505") throw new ApiError("conflict");
      throw error;
    }
  });
};
