-- v15-023 - a phone number typed in Arabic digits is the same number
--
-- Applied to project tayemwnxizkldegzvprc on 2026-12-19.
--
-- norm_phone and norm_phone_eg stripped everything that was not an ASCII digit,
-- so ٠١٠٢١٨٥٨٨٤٨ (the way an Arabic keyboard writes a number) normalised to
-- nothing: a signup with it was rejected as "رقم الموبايل غير صحيح", and a
-- lookup never matched the customer the shop already had.
--
-- Both now fold ٠-٩ and ۰-۹ to 0-9 before anything else.

CREATE OR REPLACE FUNCTION public.norm_phone(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select nullif(regexp_replace(translate(coalesce(p,''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g'), '')
$function$;

CREATE OR REPLACE FUNCTION public.norm_phone_eg(p text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  with d as (select regexp_replace(translate(coalesce(p,''), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'), '[^0-9]', '', 'g') as raw)
  select nullif(
    case
      when raw like '0020%' and length(raw) >= 13 then '0' || substr(raw, 5)
      when raw like '20%'   and length(raw) = 12   then '0' || substr(raw, 3)
      when length(raw) = 10 and left(raw, 1) = '1' then '0' || raw
      else raw
    end, '')
  from d
$function$;
