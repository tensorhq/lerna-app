A vector space has a dot product $\langle u, v \rangle = \sum_i u_i v_i$ and a norm{{side:sq-1}}.

$$
\|v\|^2 = \langle v, v \rangle \quad \text{and} \quad \mathbb{R}^n \ni v
$$

| Operation | Cost | Note |
| --- | --- | --- |
| dot product | $O(n)$ | 50% of the work{{side:sq-2}} |
| norm | $O(n)$ | uses `sqrt` & friends |

```python
def dot(u, v):
    return sum(a * b for a, b in zip(u, v))  # {braces} \ and $ are fine here
```
