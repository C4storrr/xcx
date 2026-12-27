-- =====================================================================
--  CAJA - Registro de ventas
--  Pega TODO este archivo en Supabase > SQL Editor > New query > Run.
--  Se puede ejecutar varias veces sin perder datos.
--
--  Seguridad: las tablas quedan cerradas (RLS sin políticas). La app solo
--  puede usar las funciones de abajo, y cada una exige la "clave de tienda".
-- =====================================================================

-- ---------- Tablas ----------------------------------------------------

create table if not exists config (
  id            int  primary key default 1 check (id = 1),   -- solo una fila
  clave_tienda  text not null,
  nombre_tienda text not null default 'Mi tienda'
);
insert into config (clave_tienda) values ('CAMBIA-ESTA-CLAVE')
on conflict (id) do nothing;

create table if not exists productos (
  codigo      text primary key,                 -- código de barras
  nombre      text not null,
  precio      numeric(12,2) not null check (precio >= 0),
  stock       integer,                           -- null = no se controla existencia
  actualizado timestamptz not null default now()
);
-- columnas para fotos (se agregan también si la tabla ya existía)
alter table productos add column if not exists tiene_foto   boolean not null default false;
alter table productos add column if not exists foto_version integer not null default 0;

-- Fotos aparte del catálogo, para que bajar el catálogo siga siendo rápido.
-- Se guardan como imagen JPEG comprimida (≈30-60 KB) en formato data:image/jpeg;base64,...
create table if not exists producto_fotos (
  codigo      text primary key references productos (codigo) on delete cascade,
  foto        text not null,
  actualizado timestamptz not null default now()
);

create table if not exists ventas (
  id          uuid primary key,                  -- lo genera el celular (evita duplicados)
  fecha       timestamptz not null default now(),-- hora en que se cobró
  total       numeric(12,2) not null,
  articulos   integer not null,
  metodo_pago text not null default 'efectivo',
  vendedor    text,
  dispositivo text,
  recibido    timestamptz not null default now() -- hora en que llegó al servidor
);
create index if not exists ventas_fecha_idx on ventas (fecha);

create table if not exists venta_items (
  id       bigint generated always as identity primary key,
  venta_id uuid not null references ventas (id) on delete cascade,
  codigo   text not null,
  nombre   text not null,                         -- nombre y precio al momento de la venta
  precio   numeric(12,2) not null,
  cantidad integer not null check (cantidad > 0),
  subtotal numeric(12,2) not null
);
create index if not exists venta_items_venta_idx on venta_items (venta_id);
create index if not exists venta_items_codigo_idx on venta_items (codigo);

alter table config      enable row level security;
alter table productos   enable row level security;
alter table producto_fotos enable row level security;
alter table ventas      enable row level security;
alter table venta_items enable row level security;

-- ---------- Funciones que usa la app ------------------------------------

create or replace function _verificar_clave(p_clave text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_clave is null or not exists (select 1 from config where clave_tienda = p_clave) then
    raise exception 'Clave de tienda incorrecta' using errcode = '28000';   -- la API responde 403
  end if;
end $$;

-- Catálogo completo (la app lo guarda en el celular para funcionar sin internet)
-- Devuelve un solo JSON (no filas) porque la API de Supabase corta en 1000 filas por defecto.
drop function if exists obtener_productos(text);
create function obtener_productos(p_clave text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  perform _verificar_clave(p_clave);
  return coalesce((select jsonb_agg(to_jsonb(p) order by p.nombre) from productos p), '[]'::jsonb);
end $$;

-- Crear o editar un producto
create or replace function guardar_producto(p_clave text, p_codigo text, p_nombre text, p_precio numeric)
returns productos language plpgsql security definer set search_path = public as $$
declare r productos;
begin
  perform _verificar_clave(p_clave);
  if coalesce(trim(p_codigo), '') = '' or coalesce(trim(p_nombre), '') = '' or p_precio is null or p_precio < 0 then
    raise exception 'Producto inválido' using errcode = '22023';            -- la API responde 400
  end if;
  insert into productos (codigo, nombre, precio)
  values (trim(p_codigo), trim(p_nombre), round(p_precio, 2))
  on conflict (codigo) do update
    set nombre = excluded.nombre, precio = excluded.precio, actualizado = now()
  returning * into r;
  return r;
end $$;

-- Registrar una venta completa (encabezado + artículos) en una sola transacción.
-- Si la misma venta llega dos veces (reintento sin internet) se ignora la copia.
create or replace function registrar_venta(p_clave text, p_venta jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := (p_venta->>'id')::uuid;
begin
  perform _verificar_clave(p_clave);
  if coalesce(jsonb_typeof(p_venta->'items'), '') <> 'array' or jsonb_array_length(p_venta->'items') = 0 then
    raise exception 'La venta no tiene artículos' using errcode = '22023';
  end if;

  -- el total se recalcula aquí a partir de los artículos
  insert into ventas (id, fecha, total, articulos, metodo_pago, vendedor, dispositivo)
  select v_id,
         coalesce((p_venta->>'fecha')::timestamptz, now()),
         sum(round((i->>'precio')::numeric, 2) * (i->>'cantidad')::int),
         sum((i->>'cantidad')::int),
         coalesce(nullif(p_venta->>'metodo_pago', ''), 'efectivo'),
         nullif(p_venta->>'vendedor', ''),
         nullif(p_venta->>'dispositivo', '')
  from jsonb_array_elements(p_venta->'items') i
  on conflict (id) do nothing;

  if not found then
    return jsonb_build_object('id', v_id, 'duplicada', true);
  end if;

  insert into venta_items (venta_id, codigo, nombre, precio, cantidad, subtotal)
  select v_id,
         i->>'codigo',
         coalesce(nullif(i->>'nombre', ''), i->>'codigo'),
         round((i->>'precio')::numeric, 2),
         (i->>'cantidad')::int,
         round((i->>'precio')::numeric, 2) * (i->>'cantidad')::int
  from jsonb_array_elements(p_venta->'items') i;

  -- descontar existencias solo de productos que llevan control de stock
  update productos p
     set stock = p.stock - x.cant
    from (select i->>'codigo' as codigo, sum((i->>'cantidad')::int) as cant
            from jsonb_array_elements(p_venta->'items') i
           group by 1) x
   where p.codigo = x.codigo and p.stock is not null;

  return jsonb_build_object('id', v_id, 'duplicada', false);
end $$;

-- Resumen para la pestaña "Resumen" de la app
create or replace function resumen_ventas(p_clave text, p_desde timestamptz, p_hasta timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare r jsonb;
begin
  perform _verificar_clave(p_clave);

  select jsonb_build_object(
           'num_ventas', count(*),
           'total',      coalesce(sum(total), 0),
           'articulos',  coalesce(sum(articulos), 0))
    into r
    from ventas where fecha >= p_desde and fecha < p_hasta;

  r := r || jsonb_build_object('por_metodo', (
    select coalesce(jsonb_agg(m order by m.total desc), '[]'::jsonb)
      from (select metodo_pago, count(*) as ventas, sum(total) as total
              from ventas where fecha >= p_desde and fecha < p_hasta
             group by metodo_pago) m));

  r := r || jsonb_build_object('top', (
    select coalesce(jsonb_agg(t order by t.total desc), '[]'::jsonb)
      from (select vi.codigo, max(vi.nombre) as nombre,
                   sum(vi.cantidad) as cantidad, sum(vi.subtotal) as total
              from venta_items vi join ventas v on v.id = vi.venta_id
             where v.fecha >= p_desde and v.fecha < p_hasta
             group by vi.codigo
             order by sum(vi.subtotal) desc
             limit 10) t));
  return r;
end $$;

-- Poner, cambiar o quitar (p_foto vacío/null) la foto de un producto.
-- Devuelve la nueva versión de la foto (los celulares la usan para saber si su copia está vieja).
create or replace function guardar_foto(p_clave text, p_codigo text, p_foto text)
returns integer language plpgsql security definer set search_path = public as $$
declare v_version integer;
begin
  perform _verificar_clave(p_clave);
  if not exists (select 1 from productos where codigo = p_codigo) then
    raise exception 'El producto % no existe', p_codigo using errcode = '22023';
  end if;
  if coalesce(p_foto, '') = '' then
    delete from producto_fotos where codigo = p_codigo;
  else
    if p_foto !~ '^data:image/(jpeg|png|webp);base64,' or length(p_foto) > 600000 then
      raise exception 'Foto inválida o demasiado grande' using errcode = '22023';
    end if;
    insert into producto_fotos (codigo, foto) values (p_codigo, p_foto)
    on conflict (codigo) do update set foto = excluded.foto, actualizado = now();
  end if;
  update productos
     set tiene_foto = coalesce(p_foto, '') <> '',
         foto_version = foto_version + 1,
         actualizado = now()
   where codigo = p_codigo
  returning foto_version into v_version;
  return v_version;
end $$;

-- Bajar las fotos de varios productos (máximo 50 por llamada)
create or replace function obtener_fotos(p_clave text, p_codigos text[])
returns table (codigo text, foto text, foto_version integer)
language plpgsql security definer set search_path = public as $$
begin
  perform _verificar_clave(p_clave);
  if coalesce(array_length(p_codigos, 1), 0) > 50 then
    raise exception 'Máximo 50 fotos por consulta' using errcode = '22023';
  end if;
  return query
    select f.codigo, f.foto, p.foto_version
      from producto_fotos f
      join productos p on p.codigo = f.codigo
     where f.codigo = any (p_codigos);
end $$;

-- ---------- Análisis de datos ---------------------------------------------

-- Convierte una fecha a la hora local de la tienda (por nombre de zona o por desfase en minutos)
create or replace function _a_local(p_ts timestamptz, p_tz text, p_offset_min int)
returns timestamp language sql stable as $$
  select case when coalesce(p_tz, '') <> '' then p_ts at time zone p_tz
              else (p_ts at time zone 'UTC') - make_interval(mins => coalesce(p_offset_min, 0)) end
$$;

-- Ventas de un periodo con su hora local (uso interno)
create or replace function _ventas_locales(p_desde timestamptz, p_hasta timestamptz, p_tz text, p_offset_min int)
returns table (id uuid, local timestamp, total numeric, articulos int, metodo_pago text, vendedor text)
language sql stable set search_path = public as $$
  select v.id, _a_local(v.fecha, p_tz, p_offset_min), v.total, v.articulos, v.metodo_pago, v.vendedor
    from ventas v
   where v.fecha >= p_desde and v.fecha < p_hasta
$$;

-- Todo el análisis del panel en una sola llamada (resultado en JSON).
--   p_tz: zona horaria de la tienda, ej. 'America/Mexico_City' (o null y usar p_offset_min)
create or replace function analisis_ventas(p_clave text, p_desde timestamptz, p_hasta timestamptz,
                                           p_tz text default null, p_offset_min int default 0)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r      jsonb;
  v_ini  date;
  v_fin  date;
  v_dias int;
begin
  perform _verificar_clave(p_clave);
  if p_hasta <= p_desde or p_hasta - p_desde > interval '400 days' then
    raise exception 'Periodo inválido (máximo 400 días)' using errcode = '22023';
  end if;
  v_ini  := _a_local(p_desde, p_tz, p_offset_min)::date;
  v_fin  := _a_local(p_hasta - interval '1 microsecond', p_tz, p_offset_min)::date;
  v_dias := v_fin - v_ini + 1;

  -- 1. Indicadores generales
  select jsonb_build_object(
           'desde', v_ini, 'hasta', v_fin, 'dias', v_dias,
           'num_ventas', count(*),
           'total', coalesce(sum(x.total), 0),
           'articulos', coalesce(sum(x.articulos), 0),
           'ticket_promedio', coalesce(round(avg(x.total), 2), 0),
           'articulos_por_ticket', coalesce(round(avg(x.articulos), 2), 0),
           'dias_con_venta', count(distinct x.local::date))
    into r
    from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) x;

  -- 2. Serie diaria completa (los días sin ventas aparecen con 0: necesario para pronosticar)
  r := r || jsonb_build_object('serie_diaria', (
    select jsonb_agg(jsonb_build_object('dia', d.dia, 'ventas', coalesce(x.ventas, 0),
                                        'total', coalesce(x.total, 0), 'articulos', coalesce(x.articulos, 0))
                     order by d.dia)
      from (select g::date as dia from generate_series(v_ini, v_fin, interval '1 day') g) d
      left join (select y.local::date as dia, count(*) as ventas, sum(y.total) as total, sum(y.articulos) as articulos
                   from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y
                  group by 1) x on x.dia = d.dia));

  -- 3. Ventas por día de la semana (1 = lunes) y hora
  r := r || jsonb_build_object('por_hora', (
    select coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb)
      from (select extract(isodow from y.local)::int as dow, extract(hour from y.local)::int as hora,
                   count(*) as ventas, sum(y.total) as total
              from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y
             group by 1, 2) h));

  -- 4. Productos: volumen, ingreso, demanda diaria (media y desviación contando días en 0) y clase ABC
  r := r || jsonb_build_object('productos', (
    select coalesce(jsonb_agg(to_jsonb(q) - 'suma_q2' order by q.total desc), '[]'::jsonb)
      from (
        select a.*,
               round(a.cantidad::numeric / v_dias, 3) as demanda_diaria,
               round(sqrt(greatest(0, a.suma_q2 - a.cantidad::numeric ^ 2 / v_dias) / greatest(v_dias - 1, 1)), 3)
                 as desviacion_diaria,
               p.precio as precio_actual, p.stock,
               round(sum(a.total) over (order by a.total desc, a.codigo) / nullif(sum(a.total) over (), 0), 4)
                 as participacion_acumulada,
               case when coalesce(sum(a.total) over (order by a.total desc, a.codigo
                                                     rows between unbounded preceding and 1 preceding)
                                  / nullif(sum(a.total) over (), 0), 0) < 0.80 then 'A'
                    when coalesce(sum(a.total) over (order by a.total desc, a.codigo
                                                     rows between unbounded preceding and 1 preceding)
                                  / nullif(sum(a.total) over (), 0), 0) < 0.95 then 'B'
                    else 'C' end as clase
          from (select d.codigo, max(d.nombre) as nombre, sum(d.cant) as cantidad, sum(d.total) as total,
                       sum(d.tickets) as tickets, count(*) as dias_con_venta,
                       sum(d.cant::numeric ^ 2) as suma_q2, min(d.dia) as primera, max(d.dia) as ultima
                  from (select vi.codigo, max(vi.nombre) as nombre, y.local::date as dia,
                               sum(vi.cantidad) as cant, sum(vi.subtotal) as total,
                               count(distinct vi.venta_id) as tickets
                          from venta_items vi
                          join _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y on y.id = vi.venta_id
                         group by vi.codigo, y.local::date) d
                 group by d.codigo) a
          left join productos p on p.codigo = a.codigo) q));

  -- 5. Productos del catálogo que no se vendieron en el periodo (dinero parado)
  r := r || jsonb_build_object('sin_movimiento', (
    select coalesce(jsonb_agg(to_jsonb(s) order by s.valor_inventario desc, s.nombre), '[]'::jsonb)
      from (select p.codigo, p.nombre, p.precio, p.stock,
                   coalesce(p.stock, 0) * p.precio as valor_inventario,
                   (select max(v.fecha) from venta_items vi join ventas v on v.id = vi.venta_id
                     where vi.codigo = p.codigo) as ultima_venta
              from productos p
             where not exists (select 1 from venta_items vi join ventas v on v.id = vi.venta_id
                                where vi.codigo = p.codigo and v.fecha >= p_desde and v.fecha < p_hasta)
             order by coalesce(p.stock, 0) * p.precio desc, p.nombre
             limit 100) s));

  -- 6. Análisis de canasta: pares que se compran juntos más de lo que dictaría el azar.
  --    lift = cuántas veces más de lo esperado; apalancamiento = proporción de tickets "extra" que
  --    se explican por la asociación (prioriza pares frecuentes Y fuertes). Se exige un mínimo de
  --    apariciones para descartar coincidencias (un par visto 3 veces no es un patrón).
  r := r || jsonb_build_object('pares', (
    with t as (select distinct vi.venta_id, vi.codigo
                 from venta_items vi join ventas v on v.id = vi.venta_id
                where v.fecha >= p_desde and v.fecha < p_hasta),
         n as (select count(distinct t.venta_id)::numeric as tickets from t),
         c as (select t.codigo, count(*)::numeric as cnt from t group by t.codigo),
         pr as (select ta.codigo as a, tb.codigo as b, count(*)::numeric as ab
                  from t ta join t tb on ta.venta_id = tb.venta_id and ta.codigo < tb.codigo
                 group by 1, 2)
    select coalesce(jsonb_agg(to_jsonb(z) order by z.apalancamiento desc, z.lift desc), '[]'::jsonb)
      from (select pr.a as codigo_a, coalesce(pa.nombre, pr.a) as nombre_a,
                   pr.b as codigo_b, coalesce(pb.nombre, pr.b) as nombre_b,
                   pr.ab::int as veces,
                   round(pr.ab / n.tickets, 4) as soporte,
                   round(pr.ab / ca.cnt, 3) as confianza_a_b,
                   round(pr.ab / cb.cnt, 3) as confianza_b_a,
                   round(pr.ab * n.tickets / (ca.cnt * cb.cnt), 2) as lift,
                   round(pr.ab / n.tickets - (ca.cnt / n.tickets) * (cb.cnt / n.tickets), 5) as apalancamiento
              from pr cross join n
              join c ca on ca.codigo = pr.a
              join c cb on cb.codigo = pr.b
              left join productos pa on pa.codigo = pr.a
              left join productos pb on pb.codigo = pr.b
             where pr.ab >= greatest(5, ceil(n.tickets * 0.005))
               and pr.ab * n.tickets / (ca.cnt * cb.cnt) > 1.2
             order by apalancamiento desc
             limit 25) z));

  -- 7. Formas de pago y vendedores
  r := r || jsonb_build_object(
    'por_metodo', (select coalesce(jsonb_agg(to_jsonb(m) order by m.total desc), '[]'::jsonb)
                     from (select y.metodo_pago, count(*) as ventas, sum(y.total) as total
                             from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y group by 1) m),
    'por_vendedor', (select coalesce(jsonb_agg(to_jsonb(m) order by m.total desc), '[]'::jsonb)
                       from (select coalesce(y.vendedor, '(sin nombre)') as vendedor, count(*) as ventas,
                                    sum(y.total) as total, round(avg(y.total), 2) as ticket_promedio
                               from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y group by 1) m));

  -- 8. Efecto de los cambios de precio. Comparar "unidades por día" engaña si la tienda creció o
  --    bajó en ese tiempo, así que también se mide por cada 100 ventas de toda la tienda.
  r := r || jsonb_build_object('cambios_precio', (
    select coalesce(jsonb_agg(to_jsonb(g) order by g.nombre), '[]'::jsonb)
      from (select x.codigo, max(x.nombre) as nombre,
                   jsonb_agg(jsonb_build_object('precio', x.precio, 'unidades', x.unidades,
                                                'desde', x.desde, 'hasta', x.hasta, 'dias', x.dias,
                                                'unidades_por_dia', round(x.unidades::numeric / x.dias, 2),
                                                'tickets_tienda', x.tickets_tienda,
                                                'unidades_por_100_ventas',
                                                round(100 * x.unidades::numeric / nullif(x.tickets_tienda, 0), 2))
                             order by x.desde) as tramos
              from (select w.*,
                           (select count(*) from _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) t
                             where t.local::date between w.desde and w.hasta) as tickets_tienda
                      from (select vi.codigo, max(vi.nombre) as nombre, vi.precio, sum(vi.cantidad) as unidades,
                                   min(y.local::date) as desde, max(y.local::date) as hasta,
                                   max(y.local::date) - min(y.local::date) + 1 as dias
                              from venta_items vi
                              join _ventas_locales(p_desde, p_hasta, p_tz, p_offset_min) y on y.id = vi.venta_id
                             group by vi.codigo, vi.precio) w) x
             group by x.codigo
            having count(*) > 1) g));

  return r;
end $$;

-- Exportar el detalle de ventas (para el notebook de Python o Excel), en páginas de hasta 1000 filas
create or replace function exportar_ventas(p_clave text, p_desde timestamptz, p_hasta timestamptz,
                                           p_limite int default 1000, p_desplazamiento int default 0)
returns table (venta_id uuid, fecha timestamptz, metodo_pago text, vendedor text, dispositivo text,
               codigo text, nombre text, precio numeric, cantidad int, subtotal numeric, total_venta numeric)
language plpgsql security definer set search_path = public as $$
begin
  perform _verificar_clave(p_clave);
  return query
    select v.id, v.fecha, v.metodo_pago, v.vendedor, v.dispositivo,
           i.codigo, i.nombre, i.precio, i.cantidad, i.subtotal, v.total
      from ventas v join venta_items i on i.venta_id = v.id
     where v.fecha >= p_desde and v.fecha < p_hasta
     order by v.fecha, v.id, i.id
     limit least(greatest(coalesce(p_limite, 1000), 1), 1000)
    offset greatest(coalesce(p_desplazamiento, 0), 0);
end $$;

-- ---------- Permisos ------------------------------------------------------

revoke all on function _verificar_clave(text) from public, anon, authenticated;
revoke all on function obtener_productos(text)                              from public;
revoke all on function guardar_producto(text, text, text, numeric)         from public;
revoke all on function registrar_venta(text, jsonb)                        from public;
revoke all on function resumen_ventas(text, timestamptz, timestamptz)      from public;
grant execute on function obtener_productos(text)                          to anon, authenticated;
grant execute on function guardar_producto(text, text, text, numeric)     to anon, authenticated;
grant execute on function registrar_venta(text, jsonb)                    to anon, authenticated;
grant execute on function resumen_ventas(text, timestamptz, timestamptz)  to anon, authenticated;
revoke all on function guardar_foto(text, text, text)                      from public;
revoke all on function obtener_fotos(text, text[])                         from public;
grant execute on function guardar_foto(text, text, text)                  to anon, authenticated;
grant execute on function obtener_fotos(text, text[])                     to anon, authenticated;
revoke all on function _a_local(timestamptz, text, int)                    from public, anon, authenticated;
revoke all on function _ventas_locales(timestamptz, timestamptz, text, int) from public, anon, authenticated;
revoke all on function analisis_ventas(text, timestamptz, timestamptz, text, int) from public;
revoke all on function exportar_ventas(text, timestamptz, timestamptz, int, int)  from public;
grant execute on function analisis_ventas(text, timestamptz, timestamptz, text, int) to anon, authenticated;
grant execute on function exportar_ventas(text, timestamptz, timestamptz, int, int)  to anon, authenticated;

-- ---------- Vista para revisar ventas desde el panel de Supabase ----------
-- (Table Editor o SQL:  select * from ventas_detalle order by fecha desc;)
create or replace view ventas_detalle with (security_invoker = true) as
select v.fecha, v.id as venta_id, v.vendedor, v.metodo_pago,
       i.codigo, i.nombre, i.precio, i.cantidad, i.subtotal, v.total as total_venta
  from ventas v join venta_items i on i.venta_id = v.id;
revoke all on ventas_detalle from anon, authenticated;

-- =====================================================================
--  ÚLTIMO PASO: cambia la clave de la tienda (y el nombre) con:
--    update config set clave_tienda = 'tu-clave-secreta', nombre_tienda = 'Abarrotes Lupita';
-- =====================================================================

-- recargar la API para que vea las funciones nuevas
notify pgrst, 'reload schema';
