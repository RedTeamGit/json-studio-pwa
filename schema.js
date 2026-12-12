import { addFormats, Ajv, Ajv2020 } from './vendor.js';

export function compileSchema(source) {
  const schema = JSON.parse(source);
  const Engine = /\/draft-07\/schema#?$/.test(schema?.$schema) ? Ajv : Ajv2020;
  const engine = new Engine({ allErrors: true, ownProperties: true, strict: false, logger: false });
  addFormats(engine);
  const validate = engine.compile(schema);
  if (validate.$async) throw new Error('Use a synchronous JSON Schema.');
  return validate;
}

export function validateDocument(validate, model) {
  const errors = [];
  let count = 0;
  const values = model.records ? model.value : [model.value];
  for (const [index, value] of values.entries()) {
    if (validate(value)) continue;
    const line = model.records ? model.root.children[index].key : null;
    count += validate.errors.length;
    for (const { instancePath, message, params } of validate.errors.slice(0, 30 - errors.length)) {
      errors.push({ line, path: instancePath, message: message ?? 'Failed validation', property: params.additionalProperty });
    }
  }
  return { count, errors };
}
