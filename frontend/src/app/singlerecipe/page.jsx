'use client';

import useSWR from 'swr';
import NavigationButtons from '@/components/NavigationButtons';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { useState } from 'react';
import CircularProgress from '@mui/material/CircularProgress';
import Box from '@mui/material/Box';
import AddCircleOutlineIcon from '@mui/icons-material/AddCircleOutline';
import RemoveCircleOutlineIcon from '@mui/icons-material/RemoveCircleOutline';
import { IconButton } from '@mui/material';
import ErrorView from '@/components/ErrorView';

//NOTE: A recipe with several steps should not be merged as below, but rather on separate steps or tabs

const fetcher = (...args) => fetch(...args).then(res => res.json());

function buildIngredients(ingredients) {
  let ingredientsList = [];
  for (let i = 0; i < ingredients.length; i++) {
    let object = {};
    if (ingredients[i].food != undefined) {
      object['name'] = ingredients[i].food.name
        ? ingredients[i].food.name
        : ' ';
      object['unit'] = ingredients[i].unit ? ingredients[i].unit.name : ' ';
      object['amount'] = ingredients[i].amount ? ingredients[i].amount : ' ';
      object['note'] = ingredients[i].note
        ? '(' + ingredients[i].note + ')'
        : '';
      ingredientsList.push(object);
    }
  }

  return ingredientsList;
}

// Nutrition values: [key, label, unit, name/slug pattern]
const NUTRIENTS = [
  ['energy', 'Energie', 'kcal', /calor|kalorie|energ/i],
  ['carbs', 'Kohlenhydrate', 'g', /carbohydrat|kohlenhydrat/i],
  ['protein', 'Protein', 'g', /protein|eiwei/i],
  ['fiber', 'Ballaststoffe', 'g', /fib(er|re)|ballast/i],
  ['fat', 'Fett', 'g', /^(property-)?fat|^fett/i],
];

function matchNutrient(name, slug) {
  const n = NUTRIENTS.find(
    ([, , , re]) => re.test(slug || '') || re.test(name || ''),
  );
  return n ? n[0] : null;
}

// Standard units: grams (weight) or millilitres (volume) per unit,
// keyed by Tandoor's base_unit or the (lower-case) unit name
const STANDARD_UNITS = {
  g: ['g', 1],
  gram: ['g', 1],
  gramm: ['g', 1],
  mg: ['g', 0.001],
  kg: ['g', 1000],
  kilogram: ['g', 1000],
  ounce: ['g', 28.3495],
  oz: ['g', 28.3495],
  pound: ['g', 453.592],
  lb: ['g', 453.592],
  ml: ['ml', 1],
  milliliter: ['ml', 1],
  cl: ['ml', 10],
  dl: ['ml', 100],
  l: ['ml', 1000],
  liter: ['ml', 1000],
  litre: ['ml', 1000],
  tbsp: ['ml', 14.787],
  el: ['ml', 14.787],
  esslöffel: ['ml', 14.787],
  tsp: ['ml', 4.929],
  tl: ['ml', 4.929],
  teelöffel: ['ml', 4.929],
  cup: ['ml', 236.588],
  fluid_ounce: ['ml', 29.5735],
  'fl oz': ['ml', 29.5735],
  pint: ['ml', 473.176],
  quart: ['ml', 946.353],
  gallon: ['ml', 3785.41],
};

// Maps a unit and amount to a graph node: 'g', 'ml' or the unit id for non-standard units
function toNode(unit, amount) {
  const std =
    STANDARD_UNITS[(unit.base_unit || '').trim().toLowerCase()] ||
    STANDARD_UNITS[(unit.name || '').trim().toLowerCase()];
  return std
    ? { node: std[0], amount: amount * std[1] }
    : { node: 'u' + unit.id, amount };
}

// Converts an ingredient amount to grams, using Tandoor's unit conversions
// (food specific and global). Volumes without a conversion count as 1 g/ml.
function ingredientGrams(ing, conversions) {
  if (!ing.unit) return null;
  const start = toNode(ing.unit, ing.amount);

  const edges = {};
  const addEdge = (from, to) =>
    (edges[from.node] ||= []).push({
      to: to.node,
      factor: to.amount / from.amount,
    });
  for (const c of conversions) {
    if (c.food && c.food.id !== ing.food.id) continue;
    if (!c.base_amount || !c.converted_amount) continue;
    const a = toNode(c.base_unit, c.base_amount);
    const b = toNode(c.converted_unit, c.converted_amount);
    addEdge(a, b);
    addEdge(b, a);
  }

  const found = { [start.node]: start.amount };
  const queue = [start.node];
  while (queue.length && found.g == null) {
    const node = queue.shift();
    for (const e of edges[node] || []) {
      if (found[e.to] != null) continue;
      found[e.to] = found[node] * e.factor;
      queue.push(e.to);
    }
  }
  return found.g ?? found.ml ?? null;
}

// Total weight of the recipe in grams, only if every ingredient with an amount can be converted
function recipeWeight(rawIngredients, conversions) {
  let total = 0;
  for (const ing of rawIngredients) {
    if (!ing.food || ing.is_header || ing.no_amount || !ing.amount) continue;
    const grams = ingredientGrams(ing, conversions);
    if (grams == null) return null;
    total += grams;
  }
  return total > 0 ? total : null;
}

function buildNutrition(data, rawIngredients, conversions) {
  const servings = Math.max(1, data.servings || 1);
  const perServing = {};

  // 1. Recipe properties (Tandoor stores them per serving)
  for (const p of data.properties || []) {
    const key = matchNutrient(
      p.property_type?.name,
      p.property_type?.open_data_slug,
    );
    if (key && p.property_amount != null) perServing[key] = p.property_amount;
  }

  // 2. Fallback: values computed from the ingredients (total for the recipe), only if complete
  if (Object.keys(perServing).length === 0 && data.food_properties) {
    for (const fp of Object.values(data.food_properties)) {
      const key = matchNutrient(fp.name, fp.open_data_slug);
      if (key && !fp.missing_value && fp.total_value != null)
        perServing[key] = fp.total_value / servings;
    }
  }

  if (!Object.values(perServing).some(v => v)) return null;

  const weight = recipeWeight(rawIngredients, conversions);
  const servingWeight = weight ? weight / servings : null;

  return NUTRIENTS.map(([key, label, unit]) => {
    const v = perServing[key];
    return {
      label,
      unit,
      perServing: v ?? null,
      per100g: v != null && servingWeight ? (v * 100) / servingWeight : null,
    };
  });
}

function buildInstruction(instruction) {
  let instructionsList = instruction.split('\n');
  instructionsList = instructionsList.filter(line => line !== '');
  return instructionsList;
}

function Recipe() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id');

  const url = 'http://127.0.0.1:3006/api/v1/recipe/?id=' + id;
  const { data, error, isLoading } = useSWR(url, fetcher);
  const { data: conversions } = useSWR(
    'http://127.0.0.1:3006/api/v1/unitconversions',
    fetcher,
  );

  if (isLoading)
    return (
      <div className="grid h-screen w-screen place-items-center justify-center bg-black text-white">
        <div>
          <Box sx={{ display: 'flex' }}>
            <CircularProgress />
          </Box>
          Loading...
        </div>
      </div>
    );
  if (error)
    return (
      <div className="grid h-screen w-screen place-items-center justify-center bg-black text-white">
        <div>
          <ErrorView error={error} />
        </div>
      </div>
    );

  if (!data.steps) {
    return (
      <div className="flex min-h-screen flex-col justify-between divide-y divide-solid divide-slate-300 border border-solid border-slate-300 bg-black font-[family-name:var(--font-geist-sans)]">
        {/* <header className="h-10 bg-red-500">Header</header>  */}
        <main className="h-[97dvh] flex-grow bg-black"></main>
        <footer className="flex h-[3dvh] items-center justify-center bg-black">
          <NavigationButtons />
        </footer>
      </div>
    );
  }

  function mergeIngredients(data) {
    return data.steps.reduce((acc, step) => acc.concat(step.ingredients), []);
  }

  function mergeInstructions(data) {
    return data.steps.reduce((acc, step) => acc + '\n' + step.instruction, '');
  }

  const rawIngredients = mergeIngredients(data);
  const ingredients = buildIngredients(rawIngredients);
  const nutrition = buildNutrition(
    data,
    rawIngredients,
    Array.isArray(conversions) ? conversions : [],
  );
  const instrList = buildInstruction(mergeInstructions(data)); //data.steps[0].instruction

  return (
    <div className="flex min-h-screen flex-col justify-between divide-y divide-solid divide-slate-300 border border-solid border-slate-300 bg-black font-[family-name:var(--font-geist-sans)]">
      {/* <header className="h-10 bg-red-500">Header</header> */}
      <main className="h-[97dvh] flex-grow bg-black">
        <div className="relative h-[20dvh]">
          <img
            src={data.image}
            alt="Rezept"
            className="absolute h-full w-full rounded-t object-cover"
          />
        </div>
        <div className="p-1 text-center font-[family-name:var(--font-fredericka)] text-3xl font-bold text-white">
          {data.name}
        </div>
        <div className="h-[74dvh] touch-auto overflow-y-auto">
          <IngredientsToTable
            ingredients={ingredients}
            initServings={Math.max(1, data.servings)}
            nutrition={nutrition}
          />
          <div className="p-8 font-[family-name:var(--font-fredericka)] text-3xl font-bold text-slate-500">
            Zubereitung
          </div>
          <div className="">
            {instrList ? (
              instrList.map((item, index) => (
                <div key={index} className="p-4">
                  <div className="flex h-8 w-8 items-center justify-center rounded-full border-2 border-yellow-200 p-1 text-2xl font-bold text-yellow-200">
                    {index + 1}
                  </div>
                  <div className="text-xs">
                    <br />
                  </div>
                  <div className="ml-4 border-l-2 border-yellow-200 pl-4 text-2xl text-slate-100">
                    {item}
                  </div>
                </div>
              ))
            ) : (
              <h1>loading...</h1>
            )}
          </div>
        </div>
      </main>
      <footer className="flex h-[3dvh] items-center justify-center bg-black">
        <NavigationButtons />
      </footer>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense
      fallback={
        <div className="grid h-screen w-screen place-items-center justify-center bg-black text-white">
          <div>
            <Box sx={{ display: 'flex' }}>
              <CircularProgress />
            </Box>
            Loading...
          </div>
        </div>
      }
    >
      <Recipe />
    </Suspense>
  );
}

function NutritionTable({ nutrition }) {
  const fmt = (v, unit) =>
    v == null
      ? '–'
      : v.toLocaleString('de-DE', {
          maximumFractionDigits: unit === 'kcal' ? 0 : 1,
        }) +
        ' ' +
        unit;
  const show100g = nutrition.some(n => n.per100g != null);

  return (
    <div className="mr-8 shrink-0 text-xl">
      <div className="pb-2 text-left text-slate-400">Nährwerte</div>
      <table>
        <thead>
          <tr className="border-b border-solid border-slate-400 text-base text-slate-400">
            <th></th>
            {show100g && (
              <th className="pl-6 text-right font-normal">je 100 g</th>
            )}
            <th className="pl-6 text-right font-normal">je Portion</th>
          </tr>
        </thead>
        <tbody>
          {nutrition.map(n => (
            <tr
              key={n.label}
              className="border-b border-solid border-slate-400"
            >
              <td className="text-left text-slate-100">{n.label}</td>
              {show100g && (
                <td className="pl-6 text-right text-slate-100">
                  {fmt(n.per100g, n.unit)}
                </td>
              )}
              <td className="pl-6 text-right text-slate-100">
                {fmt(n.perServing, n.unit)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IngredientsToTable({ ingredients, initServings, nutrition }) {
  const [servings, setServings] = useState(initServings);

  const handleIncrease = () => {
    setServings(servings + 1);
  };

  const handleDecrease = () => {
    setServings(Math.max(0, servings - 1));
  };

  return (
    <div className="grid w-full grid-cols-1 text-white">
      <div className="">
        <div className="pl-8 pt-4 font-[family-name:var(--font-fredericka)] text-3xl font-bold text-slate-500">
          Zutaten
        </div>
        <div className="flex items-center pl-8">
          <div className="mr-2">Portionen: </div>
          <IconButton
            aria-label="remove"
            color="primary"
            onClick={handleDecrease}
          >
            <RemoveCircleOutlineIcon />
          </IconButton>
          <div className="min-w-8 text-center">{servings}</div>
          <IconButton aria-label="add" color="primary" onClick={handleIncrease}>
            <AddCircleOutlineIcon />
          </IconButton>
        </div>
      </div>

      <div className="flex items-start justify-between gap-8 pl-8">
        <table className="w-3/5 text-2xl">
          <tbody>
            {ingredients ? (
              ingredients.map((ingredient, index) => (
                <tr
                  className="border-b border-solid border-slate-400"
                  key={index}
                >
                  <td className="min-w-16 text-left text-slate-100">
                    {(
                      (ingredient.amount * servings) /
                      initServings
                    ).toLocaleString('de-DE', { maximumFractionDigits: 2 })}
                    {/* {ingredient.unit} */}
                  </td>
                  <td className="text-left text-slate-100">
                    {ingredient.unit}
                  </td>
                  <td className="text-left text-slate-100">
                    {ingredient.name}
                    <span className="font-italic pl-2 text-base text-slate-400">
                      {ingredient.note}
                    </span>
                  </td>
                </tr>
              ))
            ) : (
              <h1>data not available...</h1>
            )}
          </tbody>
        </table>
        {nutrition && <NutritionTable nutrition={nutrition} />}
      </div>
    </div>
  );
}
