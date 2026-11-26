# Arrays

Doubling each number:

```js
console.log([1, 2, 3].map((n) => n * 2));
```

```text
[ 2, 4, 6 ]
```

Sorting numbers:

```js
console.log([10, 9, 1].sort());
```

```text
[ 1, 9, 10 ]
```

Finding the largest, after loading your own data:

```js
const values = [...];
console.log(Math.max(...values));
```

Reading the first element of an empty array throws:

```js
console.log([].at(0).toString());
```
