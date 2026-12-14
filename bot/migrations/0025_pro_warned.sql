-- «Про» заканчивается: за сутки до конца срока работодатель получает итог и кнопку «Продлить» (payments.js,
-- proEnding). По каждому сроку boost_until один раз, как pro_reported у итога после конца.
ALTER TABLE jobs ADD COLUMN pro_warned TEXT;
